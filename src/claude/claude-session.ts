import { randomUUID, type UUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { query, type McpServerStatus, type Options, type Query, type SDKMessage, type SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import { BaseSession } from '#base-session'
import { OpenFailed } from '#errors'
import {
  McpState, NoticeDelivery, SessionEventKind,
  type McpServerState, type Prompt, type SessionHistory, type SessionObserver, type SessionOptions, type TurnResult,
} from '#session'
import { TurnResults } from '#turn-results'
import { readHistory, restoreHistory } from '#history-file'
import type { ClaudeProvider } from '#runtime'
import { claudeOptions, historyFile, userMessage } from '#claude/claude-options'

const MCP_STATES: Record<McpServerStatus['status'], McpState> = {
  'connected': McpState.connected,
  'pending': McpState.pending,
  'failed': McpState.failed,
  'needs-auth': McpState.needsAuth,
  'disabled': McpState.disabled,
}
const INTERRUPTED = new Set(['aborted_streaming', 'aborted_tools'])
const CLOSE_GRACE_MS = 5000

function turnResult(result: SDKResultMessage): TurnResult {
  if (result.subtype === 'success' && !result.is_error) return TurnResults.completed(result.result)
  if (INTERRUPTED.has(result.terminal_reason ?? '')) return TurnResults.interrupted()
  return TurnResults.failed(`Claude ended the turn with ${result.terminal_reason ?? result.subtype}.`)
}

/**
 * One Claude Code process for the whole session, fed through its stream-json input.
 * Every message written gets a uuid, and Claude Code stamps each result with the uuids its turn took in:
 * that is how a turn's result is told apart from one for a notice Claude Code answered in a turn of its own.
 */
export class ClaudeSession extends BaseSession {
  private readonly input = new PassThrough({ objectMode: true })
  private readonly query: Query
  private readonly finished: Promise<void>
  private readonly id: string
  private readonly file: string
  private sent: UUID | null = null

  private constructor(d: { options: Options; observer: SessionObserver; id: string; file: string }) {
    super(d.observer)
    this.id = d.id
    this.file = d.file
    this.query = query({ prompt: this.input, options: d.options })
    this.finished = this.read()
  }

  /** A new session gets its id here; a resumed one keeps its own, its file written back first. Opened once Claude Code answers. */
  static async open(d: { provider: ClaudeProvider; session: SessionOptions }): Promise<ClaudeSession> {
    const id = d.session.resume?.id ?? randomUUID()
    // Claude Code files a session under the directory's real path, links resolved.
    const file = historyFile(d.provider.options.env.HOME, await realpath(d.session.cwd), id)
    if (d.session.resume !== null) await restoreHistory(file, d.session.resume)
    const options = claudeOptions({ provider: d.provider, token: await d.provider.token(), id, session: d.session })
    const session = new ClaudeSession({ options, observer: d.session.observer, id, file })
    try {
      await session.query.initializationResult()
      return session
    } catch {
      await session.close()
      throw new OpenFailed()
    }
  }

  sessionId(): string {
    return this.id
  }

  history(): Promise<SessionHistory> {
    return readHistory(this.file, this.id)
  }

  async mcpServers(): Promise<readonly McpServerState[]> {
    const servers = await this.query.mcpServerStatus()
    return servers.map(server => ({ name: server.name, state: MCP_STATES[server.status] }))
  }

  async reconnectMcpServer(name: string): Promise<void> {
    await this.query.reconnectMcpServer(name)
  }

  protected async startTurn(prompt: Prompt): Promise<void> {
    this.sent = this.write(prompt)
  }

  /** Claude Code takes a message written during a turn in at that turn's next step, or answers it in a turn of its own. */
  protected async steer(text: string): Promise<NoticeDelivery> {
    this.write({ text, images: [] })
    return NoticeDelivery.accepted
  }

  protected async interruptTurn(): Promise<void> {
    await this.query.interrupt()
  }

  /** Ending the input lets Claude Code finish and exit; one still busy after the grace period is stopped. */
  protected async shutdown(): Promise<void> {
    this.input.end()
    const exited = await Promise.race([this.finished.then(() => true), delay(CLOSE_GRACE_MS, false, { ref: false })])
    if (!exited) this.query.close()
    await this.finished
  }

  private async read(): Promise<void> {
    try {
      for await (const message of this.query) this.handle(message)
    } catch {
      // Claude Code exited with an error. Its message can quote the provider's answer.
    }
    this.lost()
  }

  private write(prompt: Prompt): UUID {
    const uuid = randomUUID()
    this.input.write(userMessage(prompt, uuid))
    return uuid
  }

  private handle(message: SDKMessage): void {
    this.emit({ kind: SessionEventKind.native, event: message })
    switch (message.type) {
      case 'assistant': {
        if (message.parent_tool_use_id !== null) return
        const text = message.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        if (text) this.emit({ kind: SessionEventKind.message, text })
        return
      }
      case 'result':
        this.turnEnded(turnResult(message), message.user_message_uuids ?? [])
    }
  }

  /** A result with no uuids comes from a turn that failed before it took any message in. */
  private turnEnded(result: TurnResult, answered: readonly string[]): void {
    const ours = answered.length === 0 || (this.sent !== null && answered.includes(this.sent))
    if (!ours) return this.emit({ kind: SessionEventKind.turnEnded, result })
    this.sent = null
    this.endTurn(result)
  }
}
