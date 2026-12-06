import { mkdir } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { scenario } from '#test/support/scenario'

const MODEL = 'claude-opus-5-5'
/** Claude Code names each deferred tool on a line of its own, under this sentence. */
const DEFERRED = /The following deferred tools are now available via ToolSearch\..*\n((?:.+\n)*)/
let messages = 0

/** The servers of the MCP tools named, sorted: Claude Code names one's tool `mcp__<server>__<tool>`. */
function servers(tools: readonly string[]): string[] {
  return [...new Set(tools.flatMap(tool => /^mcp__(.+?)__/.exec(tool)?.[1] ?? []))].sort()
}

/** Anthropic Messages SSE with one content block, started empty and filled by one delta. */
function respond(res: ServerResponse, block: object, delta: object, stopReason: string): void {
  const message = { id: `msg_${++messages}`, type: 'message', role: 'assistant', content: [], model: MODEL,
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
}

scenario({
  name: 'Claude Code through the Agent SDK',
  model: MODEL,
  otherModel: 'gpt-5.4',
  lateNotice: 'accepted',
  toolSearchModel: MODEL,

  async providers({ fixture, home, token, executable, toolSearch }) {
    await mkdir(home, { recursive: true })
    // Tool search would defer MCP tools behind a ToolSearch call the fixture does not script, but for the step that checks it.
    const env = { HOME: home, PATH: '/usr/bin:/bin', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ENABLE_TOOL_SEARCH: String(toolSearch) }
    const options = { env, disallowedTools: ['WebFetch'], pathToClaudeCodeExecutable: executable ?? undefined }
    return { claude: { baseUrl: fixture.url, token, options }, codex: null }
  },

  mcpExposure(body) {
    const request = JSON.parse(body)
    const texts: string[] = request.messages.flatMap((message: { content: string | { text?: string }[] }) =>
      typeof message.content === 'string' ? [message.content] : message.content.map(block => block.text ?? ''))
    const deferred = texts.flatMap(text => DEFERRED.exec(text)?.[1]?.split('\n') ?? [])
    return { upFront: servers(request.tools.map((tool: { name: string }) => tool.name)), deferred: servers(deferred) }
  },

  /**
   * Claude Code merges messages it was sent while busy into one, so the last text is the newest; a session's first
   * request ends on a system message with its environment.
   */
  lastText(body) {
    const content = JSON.parse(body).messages.findLast((message: { role: string }) => message.role === 'user').content
    return typeof content === 'string' ? content : content.at(-1).text
  },

  effortOf(body) {
    return JSON.parse(body).output_config?.effort ?? null
  },

  reply(res, text) {
    respond(res, { type: 'text', text: '' }, { type: 'text_delta', text }, 'end_turn')
  },

  callTool(res, server, tool) {
    const block = { type: 'tool_use', id: `toolu_${messages + 1}`, name: `mcp__${server}__${tool}`, input: {} }
    respond(res, block, { type: 'input_json_delta', partial_json: '{}' }, 'tool_use')
  },

  delegate(res, task) {
    const input = { description: 'Fixture task', prompt: task, subagent_type: 'general-purpose', run_in_background: true }
    const block = { type: 'tool_use', id: `toolu_${messages + 1}`, name: 'Agent', input: {} }
    respond(res, block, { type: 'input_json_delta', partial_json: JSON.stringify(input) }, 'tool_use')
  },

  refuse(res) {
    res.writeHead(403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'Refused by the fixture.' } }))
  },
})
