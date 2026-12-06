import type { UUID } from 'node:crypto'
import { join } from 'node:path'
import type { McpServerConfig, Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages'
import { McpTransport, type McpServer, type Prompt, type SessionOptions } from '#session'
import type { ClaudeProvider } from '#runtime'

function mcpConfig(server: McpServer): McpServerConfig {
  // False is left out, not sent: Claude Code's own `false` is not its default, and also defers a tool its server marks to load always.
  const loading = server.alwaysLoad ? { alwaysLoad: true } : {}
  return server.transport === McpTransport.http
    ? { type: 'http', url: server.url, headers: { ...server.headers }, ...loading }
    : { type: 'stdio', command: server.command, args: [...server.args], env: { ...server.env }, ...loading }
}

/** Claude Code waits on every server alike, as its environment says: as long as the slowest of them asks. */
function claudeWaits(servers: readonly McpServer[]): Record<string, string> {
  if (servers.length === 0) return {}
  return {
    MCP_TIMEOUT: String(Math.max(...servers.map(server => server.waits.startupMs))),
    MCP_TOOL_TIMEOUT: String(Math.max(...servers.map(server => server.waits.toolMs))),
  }
}

/** Where Claude Code keeps a session's file: under `~/.claude/projects`, by its working directory with every other character a dash. */
export function historyFile(home: string, cwd: string, id: string): string {
  return join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
}

/**
 * The provider's SDK options with the session's on top, over unattended defaults the provider may change.
 * The token goes in Claude Code's environment; the system prompt and MCP credentials in on stdin, never on its command line.
 */
export function claudeOptions(d: { provider: ClaudeProvider; token: string; id: string; session: SessionOptions }): Options {
  const { options } = d.provider
  const session = d.session
  return {
    settingSources: [],
    strictMcpConfig: true,
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    ...options,
    env: { ...options.env, ...claudeWaits(session.mcpServers), ANTHROPIC_BASE_URL: d.provider.baseUrl, ANTHROPIC_AUTH_TOKEN: d.token },
    cwd: session.cwd,
    model: session.model,
    effort: session.effort ?? undefined,
    ...(session.resume === null ? { sessionId: d.id } : { resume: d.id }),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: session.instructions },
    mcpServers: { ...options.mcpServers, ...Object.fromEntries(session.mcpServers.map(server => [server.name, mcpConfig(server)])) },
    mcpServersDelivery: 'initialize',
  }
}

/** A prompt with no image stays a plain string, as Claude Code has always been sent it. */
export function userMessage(prompt: Prompt, uuid: UUID): SDKUserMessage {
  const images: ContentBlockParam[] = prompt.images.map(image => ({
    type: 'image', source: { type: 'base64', media_type: image.type, data: Buffer.from(image.data).toString('base64') },
  }))
  const content = images.length === 0 ? prompt.text : [{ type: 'text' as const, text: prompt.text }, ...images]
  return { type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null }
}
