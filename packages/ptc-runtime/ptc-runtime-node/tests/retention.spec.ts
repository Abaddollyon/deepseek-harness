import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { describe, expect, it, onTestFinished } from 'vitest'
import { NodeConfig, resolveReplScoped, type ResolvedConfig } from '../src/config.ts'
import { createExecution, type NodeExecutionOptions } from '../src/execution.ts'
import { resolveLaunch } from '../src/launch.ts'
import { PolicyProcesses } from '../src/policy-processes.ts'

async function setupExecution(options: NodeExecutionOptions = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-ptc-retention-'))
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(FileSystem)
  await ctx.plugin(Subprocess)
  await ctx.plugin(Sandbox, {})
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: cwd })
  const base = NodeConfig({ executionMode: 'persistent-in-memory', replScoped: false })
  const config = {
    ...base,
    replScoped: resolveReplScoped(base),
    launch: resolveLaunch(base.launch),
  } as ResolvedConfig
  const processes = new PolicyProcesses(ctx)
  const execution = createExecution(ctx, config, processes, options)
  onTestFinished(async () => {
    await execution.dispose()
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  const run = (owner: object, program: string, bindings: Parameters<typeof execution.resolve>[0]['bindings'] = []) =>
    execution.run(execution.resolve({ program, bindings, cwd, stateOwner: owner }), undefined)
  return { ctx, cwd, execution, run }
}

describe('NodeExecution persistent worker retention bounds', () => {
  it('validates idleTimeoutMs and maxPersistentWorkers bounds', async () => {
    await expect(setupExecution({ idleTimeoutMs: -1 })).rejects.toThrow('idleTimeoutMs')
    await expect(setupExecution({ idleTimeoutMs: Number.NaN })).rejects.toThrow('idleTimeoutMs')
    await expect(setupExecution({ maxPersistentWorkers: -1 })).rejects.toThrow('maxPersistentWorkers')
    await expect(setupExecution({ maxPersistentWorkers: 1.5 })).rejects.toThrow('maxPersistentWorkers')
  })

  it('reaps idle persistent workers after idleTimeoutMs and starts fresh on next run', async () => {
    const { run, execution } = await setupExecution({ idleTimeoutMs: 80, maxPersistentWorkers: 0 })
    const owner = {}
    expect((await run(owner, 'var retained = 42; retained')).value).toBe(42)
    expect((await run(owner, 'retained')).value).toBe(42)

    await new Promise(resolve => setTimeout(resolve, 180))
    await execution.release(owner)
    expect((await run(owner, 'typeof retained')).value).toBe('undefined')
  })

  it('does not reap while idleTimeoutMs is 0 or while an evaluation is active', async () => {
    const { run } = await setupExecution({ idleTimeoutMs: 60, maxPersistentWorkers: 0 })
    const owner = {}
    expect((await run(owner, 'var kept = 9; kept')).value).toBe(9)
    const release = Promise.withResolvers<null>()
    const entered = Promise.withResolvers<undefined>()
    const pending = run(owner, 'await tools.hold({}); kept', [{
      global: 'tools',
      functions: {
        hold: () => {
          entered.resolve(undefined)
          return release.promise
        },
      },
    }])
    await entered.promise
    await new Promise(resolve => setTimeout(resolve, 120))
    release.resolve(null)
    expect((await pending).value).toBe(9)
  })

  it('evicts the least-recently-used idle persistent worker when exceeding maxPersistentWorkers', async () => {
    const { run } = await setupExecution({ idleTimeoutMs: 0, maxPersistentWorkers: 2 })
    const ownerA = {}
    const ownerB = {}
    const ownerC = {}

    expect((await run(ownerA, 'var marker = "A"; marker')).value).toBe('A')
    expect((await run(ownerB, 'var marker = "B"; marker')).value).toBe('B')
    // Touch A so B becomes least-recently-used.
    expect((await run(ownerA, 'marker')).value).toBe('A')
    // Starting C exceeds cap 2 and evicts idle B, keeping A alive.
    expect((await run(ownerC, 'var marker = "C"; marker')).value).toBe('C')

    expect((await run(ownerA, 'marker')).value).toBe('A')
    expect((await run(ownerB, 'typeof marker')).value).toBe('undefined')
  })

  it('never evicts an active running worker to satisfy maxPersistentWorkers', async () => {
    const { run } = await setupExecution({ idleTimeoutMs: 0, maxPersistentWorkers: 1 })
    const ownerA = {}
    const ownerB = {}
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<null>()

    const active = run(ownerA, 'var activeState = 1; await tools.wait({}); activeState', [{
      global: 'tools',
      functions: {
        wait: () => {
          entered.resolve(undefined)
          return release.promise
        },
      },
    }])
    await entered.promise
    expect((await run(ownerB, 'var secondState = 2; secondState')).value).toBe(2)
    release.resolve(null)
    expect((await active).value).toBe(1)
  })
})
