import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { scenario } from '#test/support/scenario'

/** Codex names each deferred MCP server's namespace on a line of its own, under this one. */
const DEFERRED = /Deferred tool namespaces:\n((?:- .+\n)*)/
let responses = 0

/** The servers of the namespaces named, sorted: Codex names one's `mcp__<server>`. */
function servers(namespaces: readonly string[]): string[] {
  return namespaces.flatMap(namespace => /^mcp__(.+)$/.exec(namespace)?.[1] ?? []).sort()
}

/** OpenAI Responses SSE with one output item. */
function respond(res: ServerResponse, item: object, events: readonly object[]): void {
  const response = `resp_${responses}`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of [
    { type: 'response.created', response: { id: response, status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item },
    ...events,
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: response, status: 'completed', output: [item] } },
  ]) res.write(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
}

scenario({
  name: 'Codex through app-server',
  model: 'gpt-5.4',
  otherModel: 'claude-opus-5-5',
  lateNotice: 'deferred',
  // Codex searches tools for a model its catalog says can: gpt-5.4 is not in it, gpt-5.5 is.
  toolSearchModel: 'gpt-5.5',

  async providers({ fixture, home, token, executable }) {
    // Made by the session, as on a machine Codex never ran on; its config is written only once that is.
    const codexHome = join(home, '.codex')
    const env = { HOME: home, CODEX_HOME: codexHome, PATH: '/usr/bin:/bin', TMPDIR: home }
    return { claude: null, codex: { baseUrl: `${fixture.url}/v1`, token, options: { env, codexPathOverride: executable ?? undefined } } }
  },

  mcpExposure(body) {
    const request = JSON.parse(body)
    const offered = request.tools.filter((tool: { type: string }) => tool.type === 'namespace').map((tool: { name: string }) => tool.name)
    const texts: string[] = request.input.flatMap((item: { type: string; content: { text?: string }[] }) =>
      item.type === 'message' ? item.content.map(part => part.text ?? '') : [])
    const deferred = texts.flatMap(text => DEFERRED.exec(text)?.[1]?.split('\n').map(line => line.slice('- '.length)) ?? [])
    return { upFront: servers(offered), deferred: servers(deferred) }
  },

  lastText(body) {
    const item = JSON.parse(body).input.at(-1)
    return item?.type === 'message' ? item.content.at(-1)?.text ?? '' : ''
  },

  effortOf(body) {
    return JSON.parse(body).reasoning?.effort ?? null
  },

  reply(res, text) {
    const id = `msg_${++responses}`
    const item = { id, type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text, annotations: [] }] }
    respond(res, item, [{ type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: text }])
  },

  /** Codex offers each MCP server's tools as a namespace named after the server. */
  callTool(res, server, tool) {
    const n = ++responses
    respond(res, { id: `fc_${n}`, type: 'function_call', call_id: `call_${n}`, namespace: `mcp__${server}`, name: tool, arguments: '{}', status: 'completed' }, [])
  },

  delegate(res, task) {
    const n = ++responses
    const call = { id: `fc_${n}`, type: 'function_call', call_id: `call_${n}`, namespace: 'multi_agent_v1', name: 'spawn_agent' }
    respond(res, { ...call, arguments: JSON.stringify({ message: task }), status: 'completed' }, [])
  },

  refuse(res) {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Refused by the fixture.' } }))
  },
})
