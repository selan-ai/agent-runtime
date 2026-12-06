import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { TestContext } from 'node:test'
import { McpServer as ToolServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { AgentSession, McpServer, SessionEvent, SessionObserver } from '@selan/agent-runtime'

export const MCP_FIXTURE: McpServer = {
  name: 'fixture', transport: 'stdio', command: process.execPath,
  args: [fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))], env: {}, waits: { startupMs: 30_000, toolMs: 30_000 },
  alwaysLoad: false,
}
export const REMOTE_MCP_TOKEN = 'Bearer fixture-token'

/** Answers one provider request. Returning without ending `res` holds the request open. */
export type Provider = (body: string, res: ServerResponse) => void

export class Recorder implements SessionObserver {
  readonly events: SessionEvent[] = []
  /** Called with each event as it happens, inside the session's own handling of it. */
  react: ((event: SessionEvent) => void) | null = null

  event(event: SessionEvent): void {
    this.events.push(event)
    this.react?.(event)
  }
}

/** A stateless Streamable HTTP MCP server, as a run reaches its connectors. */
async function answerMcp(req: IncomingMessage, res: ServerResponse, body: string): Promise<void> {
  const server = new ToolServer({ name: 'remote', version: '1.0.0' })
  server.registerTool('echo', { description: 'Answers echo.' }, async () => ({ content: [{ type: 'text', text: 'echo' }] }))
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => void server.close())
  await server.connect(transport)
  await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
}

/**
 * A temporary root, and a loopback endpoint that is both the agent's provider and an HTTP MCP server at `/mcp`.
 */
export class Fixture {
  readonly root: string
  readonly url: string
  readonly bodies: readonly string[]
  /** The Authorization header of every request to `/mcp`. */
  readonly mcpAuthorizations: readonly (string | undefined)[]
  /** The bearer each request to the provider carried, the way a gateway reads it. */
  readonly providerAuthorizations: readonly (string | undefined)[]

  // Plain fields, not parameter properties: Node runs these tests from the packed package without a compiler.
  private constructor(d: {
    root: string; url: string; bodies: readonly string[]; mcpAuthorizations: readonly (string | undefined)[]
    providerAuthorizations: readonly (string | undefined)[]
  }) {
    this.root = d.root
    this.url = d.url
    this.bodies = d.bodies
    this.mcpAuthorizations = d.mcpAuthorizations
    this.providerAuthorizations = d.providerAuthorizations
  }

  static async start(t: TestContext, provider: Provider): Promise<Fixture> {
    // Not resolved: on macOS the temporary directory is reached through a link, as a caller's cwd may be.
    const root = await mkdtemp(join(tmpdir(), 'agent-runtime-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const bodies: string[] = []
    const mcpAuthorizations: (string | undefined)[] = []
    const providerAuthorizations: (string | undefined)[] = []
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString('utf8')
      if (req.url === '/mcp') {
        mcpAuthorizations.push(req.headers.authorization)
        return answerMcp(req, res, body)
      }
      bodies.push(body)
      // Claude Code sends the token as a bearer (ANTHROPIC_AUTH_TOKEN), Codex as its API key, both in Authorization.
      providerAuthorizations.push(req.headers.authorization)
      provider(body, res)
    })
    // Codex asks for a WebSocket first; Selan's gateway answers 426 and Codex goes on over HTTP.
    server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => { server.closeAllConnections(); server.close() })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no fixture address')
    const fixture = new Fixture({ root, url: `http://127.0.0.1:${address.port}`, bodies, mcpAuthorizations, providerAuthorizations })
    await mkdir(join(root, 'workspace'))
    return fixture
  }

  /** The MCP server at `/mcp`, reached by a bearer token as a hosted connector is. */
  get remoteMcp(): McpServer {
    return {
      name: 'remote', transport: 'http', url: `${this.url}/mcp`, headers: { Authorization: REMOTE_MCP_TOKEN },
      waits: { startupMs: 30_000, toolMs: 30_000 }, alwaysLoad: false,
    }
  }

  get cwd(): string {
    return join(this.root, 'workspace')
  }

  /** Kills the agent process this test process started and has not closed, as an OOM kill would. */
  killAgent(): void {
    const children = execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).trim().split('\n')
    for (const pid of children) process.kill(Number(pid), 'SIGKILL')
  }

  requestsWith(text: string): string[] {
    return this.bodies.filter(body => body.includes(text))
  }
}

export async function untilConnected(session: AgentSession, name: string, ms: number): Promise<void> {
  for (let attempt = 0; attempt < ms / 100; attempt++) {
    const servers = await session.mcpServers()
    if (servers.some(server => server.name === name && server.state === 'connected')) return
    await pause(100)
  }
  throw new Error(`${name} did not connect`)
}

export async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await pause(50)
  if (!condition()) throw new Error('condition not reached')
}
