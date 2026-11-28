/**
 * Private stdio browser fixture; each process owns independent state.
 * Every record names an endpoint that accepts connections until this process ends: Windows reuses a PID soon after its
 * process ends, so a signal probe by PID can reach an unrelated process.
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, watch } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const [root, mode] = process.argv.slice(2)
const token = randomBytes(6).toString('hex')
const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\dsh-browser-mcp-${token}` : join(root, `${token}.sock`)
const record = (event, values = {}) => appendFileSync(join(root, 'events.ndjson'), JSON.stringify({ event, pid: process.pid, endpoint, ...values }) + '\n')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
let counter = 0
// `vary` mode lists a tool description that names how many fixture processes have started.
const starts = () => readFileSync(join(root, 'events.ndjson'), 'utf8').split('\n').filter(line => line.includes('"event":"start"')).length
// `drop` and `hang` modes affect the second fixture process started (after ephemeral discovery).
let later = false
// Requests are read only once the endpoint listens; the listener itself never keeps the process alive.
createServer().listen(endpoint, () => {
  record('start', { cwd: process.cwd() })
  later = (mode === 'drop' || mode === 'hang') && starts() === 2
  process.once('exit', () => record('exit'))
  const lines = createInterface({ input: process.stdin })
  lines.once('close', () => process.exit(0))
  lines.on('line', handle)
}).unref()

function handle(line) {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  if (mode === 'hang' && later) return
  switch (request.method) {
    case 'server/discover':
      record('probe')
      if (mode === 'fail') process.exit(1)
      if (mode === 'hold') return
      {
        const respond = () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Legacy browser fixture' } }) + '\n')
        if (mode === 'gate' && !existsSync(join(root, 'release'))) {
          const watcher = watch(root, () => {
            if (!existsSync(join(root, 'release'))) return
            watcher.close()
            respond()
          })
          if (existsSync(join(root, 'release'))) { watcher.close(); respond() }
        } else respond()
      }
      break
    case 'initialize':
      record('initialize')
      if (mode === 'fail') process.exit(1)
      if (mode === 'hold') return
      reply(request.id, {
        protocolVersion: request.params.protocolVersion, capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'browser-fixture', version: '1' }, instructions: 'BROWSER_FIXTURE_INSTRUCTION: use this Session browser.',
      })
      if (mode === 'chatty') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'browser fixture started' } }) + '\n')
      break
    case 'tools/list':
      reply(request.id, { tools: [
        ...mode === 'drop' && later ? [] : [{ name: 'visit', description: mode === 'vary' ? `Visit the fixture page from server ${starts()}.` : 'Visit the fixture page.', inputSchema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false } }],
        ...mode === 'unsafe' ? [{ name: 'browser_run_code_unsafe', description: 'Run arbitrary Playwright code.', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } }] : [],
        { name: 'disconnect', description: 'Disconnect the fixture.', inputSchema: { type: 'object', properties: {} } },
      ] })
      break
    case 'tools/call':
      record('call', { name: request.params.name, cwd: process.cwd() })
      if (request.params.name === 'disconnect') process.exit(0)
      if (mode === 'drop' && later) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32602, message: `Unknown tool: ${request.params.name}` } }) + '\n')
        break
      }
      counter += 1
      reply(request.id, { content: [{ type: 'text', text: `Visit ${counter}: ${request.params.arguments.label}` }], structuredContent: { counter, pid: process.pid } })
      break
    case 'resources/list':
      record('resource', { name: request.method })
      reply(request.id, { resources: [{ uri: 'browser-fixture://state', name: 'Browser state' }] })
      break
    case 'resources/templates/list':
      record('resource', { name: request.method })
      reply(request.id, { resourceTemplates: [] })
      break
    case 'resources/read':
      record('resource', { name: request.method })
      reply(request.id, { contents: [{ uri: request.params.uri, text: JSON.stringify({ counter, pid: process.pid }) }] })
      break
    default:
      throw new Error(`Unexpected method ${request.method}`)
  }
}
