/** Session-owned MCP browser processes and provider catalog activation. @module */

import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import type { McpConnectionStatusHandle } from '@deepseek-ai/dsh-mcp-client'
import { mountWithTransportWrapper } from '@deepseek-ai/dsh-mcp-client/transport-wrapper'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import { BrowserSessionError, SessionResources } from './index.ts'
import { SharedServerStart, ToolFilterTransport } from './startup.ts'
import type { DeferredServerTransport } from './startup.ts'
import type {} from '@deepseek-ai/dsh-browser-use'
import { ToolContextUnavailableError, ToolRegistryUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
// Type-only: types `ctx.get('agentPresets')`, which tells a preset-owned execution world from the Host.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-working-directory'

/**
 * When each live Session's MCP server process starts. `activation` starts it
 * while the Session's Agent is created or resumed. `first-use` records the
 * first started server's startup exchange, answers later activations from that
 * record, and starts their server at the Session's first browser tool or
 * resource call.
 */
export type BrowserServerStart = 'activation' | 'first-use'

/** Browser launch settings shared by the MCP integrations. */
export interface BrowserMcpLaunchConfig {
  /** Launch a new isolated Chromium browser for each live Session. */
  mode: 'launch'
  /** Whether Chromium runs without a visible window; defaults to true. */
  headless: boolean
  /** Chromium executable; omission uses the upstream server's installation discovery. */
  executablePath?: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
  /** When each Session's server process starts; defaults to `first-use`. */
  serverStart: BrowserServerStart
}

/** Attachment to an externally owned Chromium browser. */
export interface BrowserMcpAttachConfig {
  /** Exclusively attach one live Session to the configured browser. */
  mode: 'attach'
  /** HTTP(S) debugging URL or WS(S) browser debugging endpoint. */
  endpoint: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
  /** When each Session's server process starts; defaults to `first-use`. */
  serverStart: BrowserServerStart
}

/** Fixed launch or attachment choice for one MCP browser provider. */
export type BrowserMcpConfig = BrowserMcpLaunchConfig | BrowserMcpAttachConfig

/** Accepted browser settings before defaults apply. */
export type BrowserMcpConfigInput =
  | (Omit<BrowserMcpAttachConfig, 'serverStart'> & { serverStart?: BrowserServerStart })
  | (Omit<BrowserMcpLaunchConfig, 'headless' | 'serverStart'> & { headless?: boolean; serverStart?: BrowserServerStart })

const ServerStart: Schema<BrowserServerStart> = Schema.union([Schema.const('activation'), Schema.const('first-use')]).default('first-use')

/** Validate the browser mode before the provider reserves browser use. */
export const BrowserMcpConfig: Schema<BrowserMcpConfigInput, BrowserMcpConfig> = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
    serverStart: ServerStart,
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().pattern(/^https?:\/\/[^\s/]+|^wss?:\/\/[^\s/]+/u).required(),
    toolCallTimeoutMs: Schema.number().min(1),
    serverStart: ServerStart,
  }),
])

/**
 * Reject an invalid debugging endpoint before acquiring provider or browser resources.
 * @param config - schema-validated browser selection.
 */
export function validateBrowserMcpConfig(config: BrowserMcpConfigInput): void {
  if (config.mode !== 'attach') return
  let endpoint: URL
  try {
    endpoint = new URL(config.endpoint)
  } catch (error) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL', { cause: error })
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) || /\s/u.test(config.endpoint)) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL without whitespace')
  }
}

/** Provider-owned connection options for one live Session. */
export interface SessionMcpOptions {
  /** Provider identity and MCP tool namespace. */
  name: string
  /** Whether another live Session must wait for the attached browser to be released. */
  exclusive: boolean
  /** Executable used to start the installed MCP server. */
  command: string
  /** Arguments passed directly without a shell. */
  args: string[]
  /** Explicit overrides merged into the MCP client's scrubbed child environment. */
  env?: Record<string, string>
  /** Per-call timeout override; omission retains the MCP client default. */
  toolCallTimeoutMs?: number
  /** When each Session's server process starts. */
  serverStart: BrowserServerStart
  /** Raw upstream MCP tool names hidden from discovery and refused at execution. */
  blockedTools?: readonly string[]
  /** Idle timeout in milliseconds before an inactive browser process is reaped; `0` disables. */
  idleTimeoutMs?: number
}

interface ClientState {
  status: 'ready' | 'blocked'
  mask?: Scope
  /** The Agent's own MCP client, which records the browser tools it registered; absent while blocked. */
  client?: McpConnectionStatusHandle
}

/** Whether the Agent's preset runs it in an execution world other than the Host, such as an SSH host. */
function inOtherWorld(ctx: Context, agent: Agent): boolean {
  const presets = ctx.get('agentPresets')
  const preset = presets?.composedPreset(agent.ctx)
  return preset !== undefined && presets?.ownsWorld(preset) === true
}

/** One Agent's browser scope and the MCP client mounted in it. */
interface SessionClient {
  readonly scope: Scope
  readonly client: McpConnectionStatusHandle
}

/**
 * List the entries an Agent's root offers; without a selected root it offers none.
 * Under a PTC root these exclude the browser tools, which programs bind instead.
 * @param ctx - context reading the tool registry.
 * @param agent - viewing Agent.
 * @returns the root's entries for the Agent.
 */
function rootEntries(ctx: Context, agent: Agent): readonly ToolDefinition[] {
  try {
    return ctx.tools.getAll(agent)
  } catch (error: unknown) {
    if (error instanceof ToolRegistryUnavailableError) return []
    throw error
  }
}

/**
 * Await one MCP client during each future Agent's creation.
 * A busy attachment leaves that activation without browser tools; its other turns continue.
 * Calls are serialized per Session; unload closes every server before releasing registration.
 * @param ctx - provider context supplying browser use, Agents, tools, prompt assembly, and working directories.
 * @param options - provider identity, attachment exclusivity, and executable configuration.
 * @throws when the working-directory provider is absent, before browser resources are registered.
 */
export function mountSessionMcp(ctx: Context, options: SessionMcpOptions): void {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) throw new Error(`${options.name}: browser MCP requires a working-directory provider`)
  let resources!: SessionResources<SessionClient>
  const shared = options.serverStart === 'first-use'
    ? new SharedServerStart(options.name, (message) => { ctx.logger.warn(message) })
    : undefined
  const clients = new Map<Agent, ClientState>()
  const toolPrefix = `mcp__${options.name}__`
  const blockedTools = new Set(options.blockedTools ?? [])
  const blockedPublicNames = new Set([...blockedTools].map(rawName => `${toolPrefix}${rawName}`))
  const openFiltered = (open: () => McpClient.Transport): McpClient.Transport => (
    blockedTools.size === 0 ? open() : new ToolFilterTransport(open(), blockedTools, options.name)
  )
  const resourceTools = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
  let stopping = false
  let refreshingMasks = false

  const refreshBlockedMasks = (): void => {
    if (stopping || refreshingMasks) return
    refreshingMasks = true
    try {
      for (const [agent, state] of clients) {
        if (state.status !== 'blocked') continue
        const inherited = rootEntries(ctx, agent).filter(tool => tool.name.startsWith(toolPrefix))
        if (inherited.length === 0) continue
        state.mask ??= createScope(ctx, agent)
        state.mask.ctx.tools.restrict({ deny: inherited.map(tool => tool.name) })
      }
    } finally {
      refreshingMasks = false
    }
  }

  ctx.effect(function* () {
    yield ctx.browserUse.register(brandString<BrowserUseProviderName>(options.name))
    resources = new SessionResources(ctx, {
      label: options.name,
      exclusive: options.exclusive,
      ...options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs },
      async open(agent, signal) {
        const scope = createScope(ctx, agent)
        let cancellation: Promise<void> | undefined
        const cancel = (): void => { cancellation = scope.dispose() }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          // The server always runs on the Host: another execution world's directory can be missing there.
          const cwd = inOtherWorld(ctx, agent) ? tmpdir() : await workingDirectory.ensure(agent, signal)
          signal.throwIfAborted()
          // A descendant Agent runs only the browser tools its own client registered, never this Session's browser.
          scope.ctx.on('tools/execute', async (exec, next) => {
            if (!exec.name.startsWith(toolPrefix) || exec.agent === agent) return next()
            // A call that resolved no definition runs no browser tool; dispatch fails it as an unknown tool.
            if (exec.definition === undefined) return next()
            const caller = exec.agent
            /* v8 ignore next -- a scope-tagged listener receives only calls that name an Agent */
            const own = caller === undefined ? undefined : clients.get(caller)?.client
            if (own?.registers(exec.definition) === true) return next()
            throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
          })
          const config = McpClient.Config({
            transport: 'stdio',
            serverName: options.name,
            command: options.command,
            args: options.args,
            ...options.env === undefined ? {} : { env: options.env },
            cwd,
            ...options.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: options.toolCallTimeoutMs },
            failOnStartupError: true,
            reconnect: { enabled: false },
          })
          // Reconnect is disabled, so the client opens at most one transport generation.
          const generation: { transport?: DeferredServerTransport } = {}
          let client: McpConnectionStatusHandle
          if (shared === undefined && blockedTools.size === 0) {
            // A host per Agent mounts the client in the Agent's scope and reports the tools that client registered.
            const host = new McpClient.McpClientHost(scope.ctx.isolate('mcpClientHost'))
            client = await host.mount(config).ready
          } else if (shared === undefined) {
            client = await mountWithTransportWrapper(scope.ctx, config, open => openFiltered(open)).ready
          } else {
            client = await mountWithTransportWrapper(scope.ctx, config, (open) => {
              // The replayed startup precedes the call that started the server, so it shares that call's timeout.
              generation.transport = shared.wrap(() => openFiltered(open), config.toolCallTimeoutMs)
              return generation.transport
            }).ready
          }
          generation.transport?.commit()
          await generation.transport?.rearm()
          signal.throwIfAborted()
          return {
            value: { scope, client },
            async reap() {
              await generation.transport?.rearm()
            },
            close() {
              clients.delete(agent)
              return scope.dispose()
            },
          }
        } catch (error) {
          await (cancellation ?? scope.dispose())
          throw error
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
    })
    yield async () => {
      stopping = true
      await resources.dispose()
      clients.clear()
    }
  }, `${options.name}.sessions`)
  ctx.on('agent/created', async ({ agent, signal }) => {
    const state: ClientState = { status: resources.available(agent) ? 'ready' : 'blocked' }
    agent.ctx.effect(() => async () => {
      clients.delete(agent)
      await state.mask?.dispose()
    }, `${options.name}.activation`)
    if (state.status === 'blocked') {
      clients.set(agent, state)
      refreshBlockedMasks()
      return
    }
    try {
      state.client = (await resources.get(agent, signal)).client
    } catch (error) {
      // The browser runs on the Host: a Host failure must not keep a Session in another world from starting.
      if (signal?.aborted === true || !inOtherWorld(ctx, agent)) throw error
      ctx.logger.warn(`${options.name}: browser tools are unavailable to Session ${agent.id}: the browser server failed to start on the Host: ${String(error)}`)
      state.status = 'blocked'
      clients.set(agent, state)
      refreshBlockedMasks()
      return
    }
    clients.set(agent, state)
  }, { prepend: true })
  ctx.on('tools/change', refreshBlockedMasks)
  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = resourceTools.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && (exec.arguments as { server?: unknown }).server === options.name
    if (!exec.name.startsWith(toolPrefix) && !ownResource) return next()
    if (blockedPublicNames.has(exec.name) && exec.definition !== undefined) {
      throw new McpClient.McpToolError(`${options.name}: tool "${exec.name}" is blocked by browser provider policy`, 'MCP_TOOL_ERROR')
    }
    const agent = exec.agent
    if (agent === undefined) throw new ToolContextUnavailableError(`${options.name}: browser tools require a calling Agent`)
    if (clients.get(agent)?.status !== 'ready') {
      throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
    }
    return resources.run(agent, exec.signal, async (_scope, combined) => {
      const original = exec.signal
      exec.signal = combined
      try {
        return await next()
      } finally {
        exec.signal = original
      }
    })
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    if (agent === undefined || clients.get(agent)?.status === 'ready') return assembly
    return { ...assembly, sections: assembly.sections.filter(section => section.name !== `mcp:${options.name}`) }
  })
}
