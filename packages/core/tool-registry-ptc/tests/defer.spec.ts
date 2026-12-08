/**
 * Deferred tools under the PTC root registry: the SDK index and declaration
 * fragments, `tool_search` inside a program, the argument error a program
 * reads, and an SDK that ignores activations made while the scope presented
 * natively. The registry policy lives in the tools package's defer spec.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { PtcInspectableValue, PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunResult, PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import ToolRuntime, { RUN_CODE_NAME, defineTool } from '@deepseek-ai/dsh-tools'
import { TOOL_SEARCH_NAME, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { ToolDeferConfig, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as PtcToolRegistry from '../src/index.ts'
import { renderToolDeclarations } from '../src/ts-types.ts'
import type { ToolSdkSchema } from '../src/ts-types.ts'

const { renderToolsSdk } = PtcToolRegistry
const signal = new AbortController().signal

/** A runtime whose program the test scripts through `behavior`. */
class FakeRuntime extends PtcRuntime {
  readonly language: string
  readonly isolation = 'fake'
  behavior: (request: PtcRunRequest) => Promise<PtcRunResult> = () => Promise.resolve({ output: [] })

  constructor(ctx: Context, config: { language?: string } = {}) {
    super(ctx)
    this.language = config.language ?? 'typescript'
  }

  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 }
  }

  run(request: PtcRunRequest): Promise<PtcRunResult> {
    return this.behavior(request)
  }
}

function register(ctx: Context, name: string): void {
  ctx.tools.register(defineTool({
    name,
    description: `The ${name} tool. More detail follows here.`,
    parameters: { value: { type: 'string', required: true, description: 'The value.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: args => Promise.resolve(`${name}:${args.value}`),
  }))
}

async function setup(mode: 'native' | 'ptc', defer?: ToolDeferConfig) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, defer === undefined ? {} : { defer })
  await ctx.plugin(FakeRuntime)
  if (mode === 'native') await ctx.plugin(NativeToolRegistry)
  else await ctx.plugin(PtcToolRegistry)
  for (const name of ['bash', 'gbrain_query', 'gbrain_put_page', 'mcp__home__light_on']) register(ctx, name)
  return { ctx, runtime: ctx.ptcRuntime as FakeRuntime }
}

async function stepAgent(ctx: Context, id = 'step-agent'): Promise<Agent> {
  const session = await createUnpublishedSession(ctx, { id: SessionId(id) })
  return { ctx, id: session.id, session } as unknown as Agent
}

async function sdkOf(ctx: Context, scope?: Agent): Promise<string> {
  const resolvedScope = scope ?? await stepAgent(ctx)
  const assembly = await ctx.systemPrompt.assemble({ scope: resolvedScope, toolStep: ToolStep.capture(ctx.tools, resolvedScope) })
  return assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
}

async function wireNames(ctx: Context, scope?: Agent): Promise<string[]> {
  const assembly = await ctx.systemPrompt.assemble(scope === undefined ? {} : { scope })
  return assembly.tools.map(tool => tool.name)
}

function call(
  ctx: Context,
  name: string,
  args: Record<string, unknown>,
  agent?: Agent,
  toolStep?: ToolStep,
): Promise<ToolExecutionResult> {
  return executeModelToolFixture(ctx, {
    signal,
    callId: ToolCallId('call-1'),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent },
    ...toolStep === undefined ? {} : { toolStep },
  })
}

/** A program's printed text, as the runtime captures it. */
function printed(text: string): PtcRunResult {
  return { output: [{ type: 'text', text }] }
}

/** The JSON object a binding delivers to the program, unwrapped from its inspection text. */
function delivered(value: unknown): unknown {
  return value instanceof PtcInspectableValue ? value.value : value
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

const schema = (name: string, description = `The ${name} tool.`): ToolSdkSchema => ({
  name,
  description,
  parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
  output: { type: 'string' },
})

describe('the SDK index and declaration fragments', () => {
  it('lists deferred tools after the declarations, one line per small family and one line per large family', () => {
    const large = Array.from({ length: 9 }, (_, index) => ({ name: `cua__tool_${String(index)}`, description: 'Do a thing.' }))
    const sdk = renderToolsSdk([schema('bash')], 'function-body', [
      ...large,
      { name: 'gbrain_put_page', description: 'Write a page. Then index it.' },
      { name: 'mcp__home__light_on', description: '' },
    ])
    const [declarations, index] = sdk.split('## More tools') as [string, string]
    expect(declarations).toContain('  bash: {')
    expect(declarations).not.toContain('gbrain_put_page')
    expect(index).toContain('`inspect((await tools.tool_search({ names: ["cua__tool_0"] })).declarations)`')
    expect(index).toContain('- `cua__*` (9 tools): tool_0, tool_1, tool_2, tool_3, tool_4, tool_5, tool_6, tool_7, tool_8')
    expect(index).toContain('- `gbrain_put_page` — Write a page.')
    expect(index).toMatch(/\n- `mcp__home__light_on`$/u)
    expect(renderToolsSdk([schema('bash')])).not.toContain('## More tools')
  })

  it('renders fragments that merge into the SDK declarations', () => {
    const ts = renderToolDeclarations([schema('gbrain_put_page')])
    expect(ts).toMatch(/^```ts\ninterface ToolArgsMap \{\n {2}\/\*\* The gbrain_put_page tool\. \*\/\n {2}gbrain_put_page: \{/u)
    expect(ts).toContain('interface ToolOutputMap {\n  gbrain_put_page: string;\n}')
  })

  it('keeps the program image types in the SDK and in fragments', () => {
    const sdk = renderToolsSdk([schema('read_image'), schema('cua')], 'function-body', [{ name: 'gbrain_put_page', description: 'Write a page.' }])
    expect(sdk).toContain('declare class Image {')
    expect(sdk).toContain('declare function inspect(...values: unknown[]): void;')
    expect(sdk).toContain('  read_image: Image;')
    expect(sdk).toContain('  cua: Image | string;')
    expect(renderToolDeclarations([schema('read_image')])).toContain('  read_image: Image;')
  })
})

describe('deferral under the PTC executor', () => {
  it('changes nothing without a policy', async () => {
    const { ctx } = await setup('ptc')
    const sdk = await sdkOf(ctx)
    expect(sdk).toContain('  gbrain_put_page: {')
    expect(sdk).not.toContain('tool_search')
    expect((await ctx.systemPrompt.assemble()).sections.map(section => section.name)).not.toContain('tools:deferred')
  })

  it('declares only loaded tools plus tool_search in the SDK and keeps deferred tools callable', async () => {
    const { ctx, runtime } = await setup('ptc', { include: ['gbrain_*', 'mcp__*'], exclude: ['gbrain_query'] })
    const sdk = await sdkOf(ctx)
    expect(sdk).toContain('  gbrain_query: {')
    expect(sdk).toContain('  tool_search: {')
    expect(sdk).not.toContain('  gbrain_put_page: {')
    expect(sdk).toContain('- `gbrain_put_page` — The gbrain_put_page tool.')
    expect(await wireNames(ctx)).toEqual([RUN_CODE_NAME])
    // The SDK carries the index, so the registry's index section stays empty.
    expect((await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'tools:deferred')?.text).toBe('')

    runtime.behavior = async (request) => {
      const functions = request.bindings[0]!.functions
      const search = delivered(await functions[TOOL_SEARCH_NAME]!({ names: ['gbrain_put_page', 'bash'] })) as {
        tools: string[]
        unknown: string[]
        declarations: string
      }
      const written = await functions['gbrain_put_page']!({ value: 'v' })
      return printed(`${search.declarations}\n${JSON.stringify({ tools: search.tools, unknown: search.unknown, written }, null, 2)}`)
    }
    const result = await call(ctx, RUN_CODE_NAME, { code: 'x', description: 'Look up and call' })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('```ts\ninterface ToolArgsMap {')
    expect(text(result)).toContain('"tools": [\n    "gbrain_put_page"\n  ]')
    expect(text(result)).toContain('"unknown": [\n    "bash"\n  ]')
    expect(text(result)).toContain('"written": "gbrain_put_page:v"')
    // A direct tool_search call is refused like any other program binding.
    expect(text(await call(ctx, TOOL_SEARCH_NAME, { names: ['gbrain_put_page'] }))).toContain(
      `unknown tool "${TOOL_SEARCH_NAME}"; tools you can call directly: ${RUN_CODE_NAME}`,
    )
  })

  it('pins tool_search candidates inside a program to the model step\'s bindings', async () => {
    const { ctx, runtime } = await setup('ptc', { include: ['gbrain_*', 'mcp__*'] })
    const agent = await stepAgent(ctx, 'pinned-defer')
    const step = ToolStep.capture(ctx.tools, agent)
    const sdk = (await ctx.systemPrompt.assemble({ scope: agent, toolStep: step }))
      .sections.find(section => section.name === 'tools:sdk')?.text ?? ''
    expect(sdk).toContain('- `gbrain_put_page`')
    // Register a new deferred tool after the step pinned its bindings.
    register(ctx, 'mcp__home__late_tool')
    runtime.behavior = async (request) => {
      const functions = request.bindings[0]!.functions
      const search = delivered(
        await functions[TOOL_SEARCH_NAME]!({ names: ['gbrain_put_page', 'mcp__home__late_tool'] }),
      ) as { tools: string[]; unknown: string[] }
      return printed(JSON.stringify(search))
    }
    const pinned = await call(ctx, RUN_CODE_NAME, { code: 'x', description: 'Search pinned bindings' }, agent, step)
    expect(pinned.isError).toBe(false)
    expect(JSON.parse(text(pinned))).toMatchObject({ tools: ['gbrain_put_page'], unknown: ['mcp__home__late_tool'] })

    const nextStep = ToolStep.capture(ctx.tools, agent)
    const next = await call(ctx, RUN_CODE_NAME, { code: 'x', description: 'Search next step bindings' }, agent, nextStep)
    expect(next.isError).toBe(false)
    expect(JSON.parse(text(next))).toMatchObject({ tools: ['gbrain_put_page', 'mcp__home__late_tool'], unknown: [] })
  })

  it('attaches the SDK declaration to a deferred tool\'s argument error inside a program', async () => {
    const { ctx, runtime } = await setup('ptc', { include: ['gbrain_put_page'] })
    runtime.behavior = async (request) => {
      try {
        await request.bindings[0]!.functions['gbrain_put_page']!({})
        return { output: [] }
      } catch (error) {
        return printed((error as Error).message)
      }
    }
    const nested = text(await call(ctx, RUN_CODE_NAME, { code: 'x', description: 'Call without args' }))
    expect(nested).toContain('invalid arguments')
    expect(nested).toContain('Declaration of gbrain_put_page:\n```ts\ninterface ToolArgsMap {')
  })

  it('keeps a tool activated under native presentation listed by name in the SDK after the scope switches to PTC', async () => {
    const { ctx } = await setup('native', { include: ['gbrain_*', 'mcp__*'] })
    const session = await createUnpublishedSession(ctx, { id: SessionId('switching-agent') })
    const agent = { id: session.id, session } as unknown as Agent
    let scoped!: Context
    await ctx.plugin(Object.assign((inner: Context) => { scoped = createScope(inner, agent).ctx }, { inject: ['tools', 'systemPrompt'] }))
    expect(await wireNames(ctx, agent)).not.toContain('mcp__home__light_on')
    const result = await call(ctx, TOOL_SEARCH_NAME, { names: ['mcp__home__light_on'] }, agent)
    expect(text(result)).toContain('Declarations for mcp__home__light_on:\n[')
    expect(await wireNames(ctx, agent)).toContain('mcp__home__light_on')
    await scoped.plugin(PtcToolRegistry)
    const sdk = await sdkOf(ctx, agent)
    expect(sdk).toContain('- `mcp__home__light_on` — The mcp__home__light_on tool.')
    expect(sdk).not.toContain('  mcp__home__light_on: {')
  })

  it('shadows the deployment policy per scope', async () => {
    const { ctx } = await setup('ptc', { include: ['gbrain_*'] })
    const session = await createUnpublishedSession(ctx, { id: SessionId('scoped') })
    const agent = { id: session.id, session } as unknown as Agent
    let scoped!: Context
    await ctx.plugin(Object.assign((inner: Context) => { scoped = createScope(inner, agent).ctx }, { inject: ['tools', 'systemPrompt'] }))
    const dispose = scoped.tools.deferAs({ include: ['bash'] })
    const sdk = await sdkOf(ctx, agent)
    expect(sdk).toContain('  gbrain_put_page: {')
    expect(sdk).toContain('- `bash` — The bash tool.')
    dispose()
    expect(await sdkOf(ctx, agent)).toContain('- `gbrain_put_page` — The gbrain_put_page tool.')
  })
})
