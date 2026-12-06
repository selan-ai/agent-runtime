export type ValueOf<T> = T[keyof T]

export const AgentKind = { claude: 'claude', codex: 'codex' } as const
export type AgentKind = ValueOf<typeof AgentKind>

export const TurnEnding = { completed: 'completed', interrupted: 'interrupted', failed: 'failed' } as const
export type TurnEnding = ValueOf<typeof TurnEnding>

export const NoticeDelivery = { accepted: 'accepted', deferred: 'deferred' } as const
export type NoticeDelivery = ValueOf<typeof NoticeDelivery>

export const McpState = {
  connected: 'connected', pending: 'pending', failed: 'failed', needsAuth: 'needsAuth', disabled: 'disabled',
} as const
export type McpState = ValueOf<typeof McpState>

export const ImageType = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const
export type ImageType = ValueOf<typeof ImageType>

export const McpTransport = { http: 'http', stdio: 'stdio' } as const
export type McpTransport = ValueOf<typeof McpTransport>

export const Effort = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' } as const
export type Effort = ValueOf<typeof Effort>

export const SessionEventKind = { message: 'message', turnEnded: 'turnEnded', native: 'native' } as const
export type SessionEventKind = ValueOf<typeof SessionEventKind>

export type PromptImage = Readonly<{ type: ImageType; data: Uint8Array }>
export type Prompt = Readonly<{ text: string; images: readonly PromptImage[] }>

/** How long the agent waits on a server: for it to start, and for one of its tool calls. */
export type McpWaits = Readonly<{ startupMs: number; toolMs: number }>
export type HttpMcpServer = Readonly<{
  name: string; transport: typeof McpTransport.http; url: string; headers: Readonly<Record<string, string>>; waits: McpWaits
  /** Its tools are offered from the first request, never behind the agent's tool search; false leaves the agent's default. */
  alwaysLoad: boolean
}>
export type StdioMcpServer = Readonly<{
  name: string; transport: typeof McpTransport.stdio; command: string; args: readonly string[]; env: Readonly<Record<string, string>>
  waits: McpWaits
  /** Its tools are offered from the first request, never behind the agent's tool search; false leaves the agent's default. */
  alwaysLoad: boolean
}>
export type McpServer = HttpMcpServer | StdioMcpServer
export type McpServerState = Readonly<{ name: string; state: McpState }>

export type TurnResult =
  | Readonly<{ kind: typeof TurnEnding.completed; reply: string }>
  | Readonly<{ kind: typeof TurnEnding.interrupted }>
  | Readonly<{ kind: typeof TurnEnding.failed; reason: string }>

/** An agent's own record of a session, to resume it on any machine. */
export type SessionHistory = Readonly<{ id: string; data: Uint8Array }>

export type SessionEvent =
  | Readonly<{ kind: typeof SessionEventKind.message; text: string }>
  | Readonly<{ kind: typeof SessionEventKind.turnEnded; result: TurnResult }>
  /**
   * Everything the agent reports, as it reports it, for what this interface does not say (a transcript, background work):
   * a Claude Agent SDK message, or a Codex app-server notification `{ method, params }`. Parse it before use.
   */
  | Readonly<{ kind: typeof SessionEventKind.native; event: unknown }>

export interface SessionObserver {
  event(event: SessionEvent): void
}

export type SessionOptions = Readonly<{
  cwd: string
  /** Picks the agent: OpenAI's models (an id naming `gpt` anywhere, `o*`, `codex-*`) run on Codex, every other on Claude Code. */
  model: string
  /** How hard the agent thinks; null leaves the agent's own default. */
  effort: Effort | null
  /** Appended to the agent's own system prompt. */
  instructions: string
  mcpServers: readonly McpServer[]
  /** A `history()` of an earlier session of the same agent, in the same `cwd`; it is written back and resumed. */
  resume: SessionHistory | null
  observer: SessionObserver
}>

export interface AgentRuntime {
  open(options: SessionOptions): Promise<AgentSession>
}

/** One agent process for the whole session: every turn, notice and interruption goes to it. */
export interface AgentSession {
  /** Resolves when the turn ends. A second call while one runs rejects with TurnInProgress. */
  runTurn(prompt: Prompt): Promise<TurnResult>
  /** Adds text to the running turn without stopping it. `deferred` means no turn took it: send it with the next prompt. */
  deliverNotice(text: string): Promise<NoticeDelivery>
  /**
   * Stops the running turn; `runTurn` then resolves `interrupted` and the session stays usable.
   * A notice the agent had not read yet is answered in a turn of its own (Claude) or dropped (Codex).
   */
  interrupt(): Promise<void>
  mcpServers(): Promise<readonly McpServerState[]>
  reconnectMcpServer(name: string): Promise<void>
  /** The agent's id for this session. */
  sessionId(): string
  /** The agent's record of this session so far, for `resume`. */
  history(): Promise<SessionHistory>
  /** Ends the session and its process. Safe to call more than once. */
  close(): Promise<void>
  /** Resolves once the process has ended, closed or gone by itself. */
  ended(): Promise<void>
}
