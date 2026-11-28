/**
 * Browser resource ownership for the experimental providers. Resources belong
 * to an exact live Agent activation and never transfer to a resumed Session.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { BrowserSessionError } from './error.ts'

export { BROWSER_SESSION_ERROR_CODES, BrowserSessionError, type BrowserSessionErrorCode } from './error.ts'

/** Default idle timeout before an inactive browser resource is reaped (10 minutes). */
export const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000

/** One provider-owned browser or connection and its quiescent cleanup. */
export interface OwnedSessionResource<T> {
  /** Provider-private handle exposed to operations. */
  value: T
  /** Stop admission, interrupt pending operations, and await resource shutdown. */
  close: () => Promise<void>
  /**
   * Release the active browser process after idle timeout while keeping Session
   * registrations intact so a subsequent call transparently restarts it.
   */
  reap?: () => Promise<void>
}

/** Resource creation and attachment ownership selected by one provider. */
export interface SessionResourceOptions<T> {
  /** Provider name included in lifecycle diagnostics. */
  label: string
  /** Reserve one existing browser for at most one live Session. */
  exclusive: boolean
  /**
   * Idle timeout in milliseconds before an inactive browser is reaped;
   * defaults to {@link DEFAULT_IDLE_TIMEOUT_MS} (10 minutes), `0` disables.
   */
  idleTimeoutMs?: number
  /**
   * Acquire one resource; reject only after rolling back partial acquisition.
   * @param agent - exact live owner of this acquisition.
   * @param signal - aborts when that owner or the provider is disposed.
   * @returns the acquired resource and its cleanup.
   */
  open: (agent: Agent, signal: AbortSignal) => Promise<OwnedSessionResource<T>>
}

interface Entry<T> {
  controller: AbortController
  ready: Promise<OwnedSessionResource<T>>
  tail: Promise<void>
  activeOps: number
  idleTimer?: ReturnType<typeof setTimeout> | undefined
  reaping?: Promise<void> | undefined
  closing?: Promise<void> | undefined
}

/** The cancellation thrown for a non-`Error` abort reason; the tool registry records it as `ABORTED`. */
function operationCanceled(reason: unknown): Error {
  const error = new Error('browser operation canceled', { cause: reason })
  error.name = 'AbortError'
  return error
}

/** Stop a caller's wait while retaining handlers on the resource owner's work. */
function awaitOperation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => { reject(signal.reason instanceof Error ? signal.reason : operationCanceled(signal.reason)) }
    signal.addEventListener('abort', aborted, { once: true })
    void operation.then((value) => {
      signal.removeEventListener('abort', aborted)
      resolve(value)
    }, (error: unknown) => {
      signal.removeEventListener('abort', aborted)
      reject(error instanceof Error ? error : new Error(String(error), { cause: error }))
    })
  })
}

/**
 * Lazily acquires one resource per live Session and serializes its operations.
 * Provider disposal closes connections before awaiting operations, allowing
 * transport closure to interrupt work whose upstream API has no abort support.
 */
export class SessionResources<T> {
  private readonly entries = new Map<Agent, Entry<T>>()
  private readonly ownerCleanups = new Map<Agent, () => Promise<void>>()
  private readonly disposedOwners = new WeakSet<Agent>()
  private readonly idleTimeoutMs: number
  private disposing: Promise<void> | undefined

  /**
   * @param ctx - provider context with the live Agent registry.
   * @param options - provider-owned acquisition and attachment policy.
   */
  constructor(private readonly ctx: Context, private readonly options: SessionResourceOptions<T>) {
    const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 0) {
      throw new RangeError(`${options.label}: idleTimeoutMs must be a non-negative finite number`)
    }
    this.idleTimeoutMs = idleTimeoutMs
  }

  /**
   * Check admission without reserving or acquiring a browser.
   * @param agent - exact live Agent that would own the resource.
   * @returns whether this owner can use or acquire the configured browser.
   */
  available(agent: Agent): boolean {
    return this.disposing === undefined && !this.disposedOwners.has(agent)
      && this.ctx.get('agents')?.get(agent.id) === agent
      && (this.entries.has(agent) || !this.options.exclusive || this.entries.size === 0)
  }

  /**
   * Obtain the current activation's resource, acquiring it once when absent.
   * @param agent - exact live owner, never merely a durable Session id.
   * @param signal - optional cancellation of this wait; acquisition remains Session-owned.
   * @returns the provider's resource after acquisition and ownership checks.
   */
  async get(agent: Agent, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const existing = this.entries.get(agent)
    if (existing?.reaping !== undefined) {
      const wait = existing.reaping.catch(() => undefined)
      await (signal === undefined ? wait : awaitOperation(wait, signal))
      signal?.throwIfAborted()
    }
    const entry = this.entry(agent)
    this.clearIdleTimer(entry)
    const resource = await (signal === undefined ? entry.ready : awaitOperation(entry.ready, signal))
    signal?.throwIfAborted()
    entry.controller.signal.throwIfAborted()
    this.armIdleTimer(agent, entry)
    return resource.value
  }

  /**
   * Run after earlier operations on this Session settle; other Sessions proceed independently.
   * Cancellation stops this caller's acquisition wait without canceling Session-owned initialization.
   * It reaches an active provider operation and prevents queued work from starting.
   * @param agent - exact live resource owner.
   * @param signal - cancellation for this operation.
   * @param operation - provider call, which must retain ownership until its work settles.
   * @returns the operation result or its acquisition, cancellation, or execution failure.
   */
  run<R>(agent: Agent, signal: AbortSignal, operation: (resource: T, signal: AbortSignal) => Promise<R>): Promise<R> {
    signal.throwIfAborted()
    const existing = this.entries.get(agent)
    if (existing?.reaping !== undefined) {
      const wait = existing.reaping.catch(() => undefined)
      return awaitOperation(wait, signal).then(() => this.run(agent, signal, operation))
    }
    const entry = this.entry(agent)
    entry.activeOps += 1
    this.clearIdleTimer(entry)
    const combined = AbortSignal.any([signal, entry.controller.signal])
    const releaseDisposed = () => {
      const reason = signal.reason as { kind?: unknown } | undefined
      if (reason?.kind !== 'disposed') return
      this.disposedOwners.add(agent)
      // AgentHandle waits for idle before disposing its scope; close interrupts the owned operation first.
      void this.closeEntry(agent, entry).catch((error: unknown) => {
        this.ctx.logger.warn(`${this.options.label}: browser cleanup during Session cancellation failed: ${String(error)}`)
      })
    }
    signal.addEventListener('abort', releaseDisposed, { once: true })
    const task = entry.tail.then(async () => {
      combined.throwIfAborted()
      const resource = await awaitOperation(entry.ready, combined)
      combined.throwIfAborted()
      const result = await operation(resource.value, combined)
      combined.throwIfAborted()
      return result
    }).finally(() => {
      signal.removeEventListener('abort', releaseDisposed)
      entry.activeOps -= 1
      this.armIdleTimer(agent, entry)
    })
    // The queue tracks settlement independently of a caller observing its error.
    entry.tail = task.then(() => {}, () => {})
    return task
  }

  /**
   * Stop new acquisitions and await every acquired resource and owned operation.
   * A failed close retains its entry and rejects disposal, preserving exclusive ownership.
   * @returns the shared quiescent disposal promise.
   */
  dispose(): Promise<void> {
    return this.disposing ??= Promise.resolve().then(async () => {
      const settled = await Promise.allSettled([...this.entries].map(([agent, entry]) => this.closeEntry(agent, entry)))
      const errors = settled.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
      if (errors.length > 0) {
        throw new BrowserSessionError(`${this.options.label}: browser cleanup failed`, 'BROWSER_CLEANUP_FAILED', {
          cause: new AggregateError(errors, `${this.options.label}: browser cleanup failed`),
        })
      }
      await Promise.all([...this.ownerCleanups.values()].map(close => close()))
    })
  }

  private clearIdleTimer(entry: Entry<T>): void {
    if (entry.idleTimer === undefined) return
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }

  private armIdleTimer(agent: Agent, entry: Entry<T>): void {
    this.clearIdleTimer(entry)
    if (this.idleTimeoutMs === 0 || this.disposing !== undefined || entry.closing !== undefined || entry.reaping !== undefined) return
    if (entry.activeOps > 0 || this.entries.get(agent) !== entry) return
    const timer = setTimeout(() => {
      entry.idleTimer = undefined
      this.onIdleTimeout(agent, entry)
    }, this.idleTimeoutMs)
    timer.unref()
    entry.idleTimer = timer
  }

  private canReap(agent: Agent, entry: Entry<T>): boolean {
    return this.disposing === undefined && entry.closing === undefined && entry.reaping === undefined
      && entry.activeOps === 0 && this.entries.get(agent) === entry
  }

  private onIdleTimeout(agent: Agent, entry: Entry<T>): void {
    if (!this.canReap(agent, entry)) return
    const task = entry.tail.then(async () => {
      if (!this.canReap(agent, entry)) return
      const resource = await entry.ready.catch(() => undefined)
      if (resource === undefined || !this.canReap(agent, entry)) return
      if (resource.reap !== undefined) {
        await resource.reap()
        return
      }
      await this.reapEntry(agent, entry, resource)
    }).catch((error: unknown) => {
      this.ctx.logger.warn(`${this.options.label}: idle browser cleanup failed: ${String(error)}`)
    })
    entry.tail = task.then(() => {}, () => {})
  }

  private reapEntry(agent: Agent, entry: Entry<T>, resource: OwnedSessionResource<T>): Promise<void> {
    this.clearIdleTimer(entry)
    return entry.reaping ??= Promise.resolve().then(async () => {
      entry.controller.abort(new BrowserSessionError(`${this.options.label}: Session browser closed after idle timeout`, 'BROWSER_CLOSED'))
      await resource.close()
      if (this.entries.get(agent) === entry) this.entries.delete(agent)
    })
  }

  private entry(agent: Agent): Entry<T> {
    if (this.disposing !== undefined || this.disposedOwners.has(agent) || this.ctx.get('agents')?.get(agent.id) !== agent) {
      throw new BrowserSessionError(`${this.options.label}: Session is not a live browser owner`, 'BROWSER_OWNER_NOT_LIVE')
    }
    const current = this.entries.get(agent)
    if (current !== undefined) return current
    if (this.options.exclusive && this.entries.size > 0) {
      throw new BrowserSessionError(`${this.options.label}: attached browser is already reserved by another Session`, 'BROWSER_LOCKED')
    }
    if (!this.ownerCleanups.has(agent)) {
      const cleanup = agent.ctx.effect(() => async () => {
        this.disposedOwners.add(agent)
        const owned = this.entries.get(agent)
        if (owned !== undefined) await this.closeEntry(agent, owned)
        this.ownerCleanups.delete(agent)
      }, `${this.options.label}.session`)
      this.ownerCleanups.set(agent, cleanup)
    }
    const controller = new AbortController()
    const entry: Entry<T> = {
      controller,
      ready: Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return this.options.open(agent, controller.signal)
      }).catch((error: unknown) => {
        // open() owns rollback; a failed acquisition has no remaining resource.
        this.clearIdleTimer(entry)
        this.entries.delete(agent)
        throw error
      }),
      tail: Promise.resolve(),
      activeOps: 0,
    }
    // Acquisition can outlive every canceled caller; later consumers still receive its failure.
    void entry.ready.catch(() => {})
    this.entries.set(agent, entry)
    return entry
  }

  private closeEntry(agent: Agent, entry: Entry<T>): Promise<void> {
    this.clearIdleTimer(entry)
    return entry.closing ??= Promise.resolve().then(async () => {
      if (entry.reaping !== undefined) {
        await entry.reaping
        return
      }
      entry.controller.abort(new BrowserSessionError(`${this.options.label}: Session browser is closing`, 'BROWSER_CLOSED'))
      const resource = await entry.ready.catch(() => undefined)
      try {
        await resource?.close()
      } finally {
        await entry.tail
      }
      this.entries.delete(agent)
    })
  }
}
