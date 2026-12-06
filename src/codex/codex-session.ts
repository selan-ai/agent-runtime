import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { BaseSession } from '#base-session'
import { OpenFailed } from '#errors'
import {
  McpState, McpTransport, NoticeDelivery, SessionEventKind,
  type Effort, type McpServer, type McpServerState, type Prompt, type SessionHistory, type SessionOptions, type TurnResult,
} from '#session'
import { TurnResults } from '#turn-results'
import { AppServer } from '#codex/app-server'
import { codexBinary } from '#codex/codex-binary'
import { readHistory, restoreHistory } from '#history-file'
import type { CodexProvider } from '#runtime'
import { AgentMessageCompleted, McpServerList, ThreadOpened, TurnCompleted, TurnOpened } from '#codex/protocol'

const CONNECTION_STATES = new Map<string | null, McpState>([
  [null, McpState.pending],
  ['notStarted', McpState.pending],
  ['starting', McpState.pending],
  ['connected', McpState.connected],
  ['authenticationRequired', McpState.needsAuth],
  ['failed', McpState.failed],
  ['cancelled', McpState.failed],
  ['disabled', McpState.disabled],
])
/** Codex's reasoning levels stop at `xhigh`. */
const EFFORTS: Record<Effort, string> = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' }
const TURN_ENDINGS = new Map<string, (reply: string) => TurnResult>([
  ['completed', reply => TurnResults.completed(reply)],
  ['interrupted', () => TurnResults.interrupted()],
  ['failed', () => TurnResults.failed('Codex ended the turn with an error.')],
])

// Codex 0.172.0 sends no status outside these tables: a later one that adds some still ends its turns and names its servers.
/* node:coverage disable */
function connectionState(status: string | null): McpState {
  return CONNECTION_STATES.get(status) ?? McpState.failed
}

function turnEnding(status: string): (reply: string) => TurnResult {
  return TURN_ENDINGS.get(status) ?? (() => TurnResults.failed('Codex ended the turn in a state this library does not know.'))
}
/* node:coverage enable */

function userInput(prompt: Prompt) {
  const images = prompt.images.map(image => ({
    type: 'image', url: `data:${image.type};base64,${Buffer.from(image.data).toString('base64')}`,
  }))
  return [{ type: 'text', text: prompt.text, text_elements: [] }, ...images]
}

/** Codex reads MCP servers from its config; a thread's own config is sent on stdin, not on a command line. */
function mcpConfig(server: McpServer) {
  // Each server's own: Codex's defaults, 10 s to start and 60 s a call, are shorter than a connector or `npx -y` takes.
  const waits = { startup_timeout_sec: Math.ceil(server.waits.startupMs / 1000), tool_timeout_sec: Math.ceil(server.waits.toolMs / 1000) }
  // Codex defers every server's tools behind its tool search, for a model its catalog says can search, unless kept out of it.
  const loading = server.alwaysLoad ? { omit_tools_from: ['deferred'] } : {}
  return server.transport === McpTransport.http
    ? { url: server.url, http_headers: { ...server.headers }, ...waits, ...loading }
    : { command: server.command, args: [...server.args], env: { ...server.env }, ...waits, ...loading }
}

/** Codex finds a thread's rollout by the id at the end of its name, wherever under `sessions` it is. */
function restoredFile(codexHome: string, id: string): string {
  return join(codexHome, 'sessions', 'restored', `rollout-2000-01-01T00-00-00-${id}.jsonl`)
}

async function openThread(
  server: AppServer, session: SessionOptions, token: string,
): Promise<z.infer<typeof ThreadOpened>['thread']> {
  await server.initialize()
  // app-server reads no API key from its environment: the provider's token goes in on stdin, kept in memory alone.
  await server.request('account/login/start', { type: 'apiKey', apiKey: token })
  const thread = {
    cwd: session.cwd,
    model: session.model,
    developerInstructions: session.instructions,
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
    config: { mcp_servers: Object.fromEntries(session.mcpServers.map(server => [server.name, mcpConfig(server)])) },
  }
  const answer = session.resume === null
    ? await server.request('thread/start', thread)
    : await server.request('thread/resume', { ...thread, threadId: session.resume.id, excludeTurns: true })
  return ThreadOpened.parse(answer).thread
}

const UNREPORTED = [
  '--config', 'analytics.enabled=false', '--config', 'feedback.enabled=false', '--config', 'cli_auth_credentials_store="ephemeral"',
]

/** One `codex app-server` and one thread for the whole session. */
export class CodexSession extends BaseSession {
  private readonly server: AppServer
  private readonly threadId: string
  private readonly file: string
  private readonly effort: string | null
  /** The running turn's id, from Codex's answer to `turn/start`. */
  private turnId: Promise<string> | null = null
  private reply = ''

  private constructor(d: { server: AppServer; thread: z.infer<typeof ThreadOpened>['thread']; session: SessionOptions }) {
    super(d.session.observer)
    this.server = d.server
    this.threadId = d.thread.id
    this.file = d.thread.path
    this.effort = d.session.effort === null ? null : EFFORTS[d.session.effort]
  }

  /**
   * Writes a resumed session's file back, starts `codex app-server` signed in with the provider's token, and opens the
   * thread. What Codex says before the session exists goes nowhere.
   */
  static async open(d: { provider: CodexProvider; session: SessionOptions }): Promise<CodexSession> {
    const { options } = d.provider
    // Codex will not start on a CODEX_HOME that does not exist, and a fresh machine has none.
    await mkdir(options.env.CODEX_HOME, { recursive: true })
    if (d.session.resume !== null) await restoreHistory(restoredFile(options.env.CODEX_HOME, d.session.resume.id), d.session.resume)
    const launch = {
      executable: options.codexPathOverride ?? codexBinary(),
      // An unattended session reports nothing home: Codex's analytics and feedback go to OpenAI, not the provider.
      args: ['--config', `openai_base_url=${JSON.stringify(d.provider.baseUrl)}`, ...UNREPORTED],
      env: { ...options.env },
    }
    const token = await d.provider.token()
    let session: CodexSession | null = null
    const server = new AppServer({
      launch,
      cwd: d.session.cwd,
      events: { notification: (method, params) => session?.notified(method, params), lost: () => session?.lost() },
    })
    try {
      session = new CodexSession({ server, thread: await openThread(server, d.session, token), session: d.session })
      return session
    } catch {
      await server.stop()
      throw new OpenFailed()
    }
  }

  sessionId(): string {
    return this.threadId
  }

  history(): Promise<SessionHistory> {
    return readHistory(this.file, this.threadId)
  }

  async mcpServers(): Promise<readonly McpServerState[]> {
    const answer = await this.server.request('mcpServerStatus/list', { threadId: this.threadId, detail: 'toolsAndAuthOnly' })
    return McpServerList.parse(answer).data.map(server => ({
      name: server.name, state: connectionState(server.runtimeStatus),
    }))
  }

  /** Codex has no per-server reconnect: reloading the MCP configuration restarts the servers. */
  async reconnectMcpServer(): Promise<void> {
    await this.server.request('config/mcpServer/reload', undefined)
  }

  protected async startTurn(prompt: Prompt): Promise<void> {
    this.reply = ''
    this.turnId = this.server.request('turn/start', { threadId: this.threadId, input: userInput(prompt), effort: this.effort })
      .then(answer => TurnOpened.parse(answer).turn.id)
    await this.turnId
  }

  /** `expectedTurnId` makes Codex refuse text meant for a turn that has already ended; refused text waits for the next prompt. */
  protected async steer(text: string): Promise<NoticeDelivery> {
    try {
      const expectedTurnId = await this.turnId
      await this.server.request('turn/steer', { threadId: this.threadId, expectedTurnId, input: userInput({ text, images: [] }) })
      return NoticeDelivery.accepted
    } catch {
      return NoticeDelivery.deferred
    }
  }

  protected async interruptTurn(): Promise<void> {
    await this.server.request('turn/interrupt', { threadId: this.threadId, turnId: await this.turnId })
  }

  protected async shutdown(): Promise<void> {
    await this.server.stop()
  }

  private notified(method: string, params: unknown): void {
    this.emit({ kind: SessionEventKind.native, event: { method, params } })
    switch (method) {
      case 'item/completed':
        return this.on(AgentMessageCompleted, params, ({ item }) => this.agentMessage(item.text))
      case 'turn/completed':
        return this.on(TurnCompleted, params, ({ turn }) => this.turnCompleted(turn.status))
    }
  }

  /** Only this session's thread counts: a sub-agent Codex starts has threads of its own on the same server. */
  private on<T extends { threadId: string }>(schema: z.ZodType<T>, params: unknown, handle: (params: T) => void): void {
    const parsed = schema.safeParse(params)
    if (parsed.success && parsed.data.threadId === this.threadId) handle(parsed.data)
  }

  private agentMessage(text: string): void {
    this.reply = text
    this.emit({ kind: SessionEventKind.message, text })
  }

  private turnCompleted(status: string): void {
    this.endTurn(turnEnding(status)(this.reply))
  }
}
