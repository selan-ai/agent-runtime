import { SessionClosed, TurnInProgress } from '#errors'
import {
  NoticeDelivery, SessionEventKind,
  type AgentSession, type McpServerState, type Prompt, type SessionEvent, type SessionHistory, type SessionObserver, type TurnResult,
} from '#session'
import { TurnResults } from '#turn-results'

/**
 * The rules every provider shares: one turn at a time, notices and interruptions only while a turn runs,
 * nothing after close. A provider implements how a turn starts, is steered, is interrupted and how it shuts down,
 * and reports what its agent does through `emit` and `endTurn`.
 */
export abstract class BaseSession implements AgentSession {
  private readonly observer: SessionObserver
  private turn: PromiseWithResolvers<TurnResult> | null = null
  private closing: Promise<void> | null = null
  private readonly end = Promise.withResolvers<void>()

  constructor(observer: SessionObserver) {
    this.observer = observer
  }

  abstract sessionId(): string
  abstract history(): Promise<SessionHistory>
  abstract mcpServers(): Promise<readonly McpServerState[]>
  abstract reconnectMcpServer(name: string): Promise<void>
  protected abstract startTurn(prompt: Prompt): Promise<void>
  protected abstract steer(text: string): Promise<NoticeDelivery>
  protected abstract interruptTurn(): Promise<void>
  protected abstract shutdown(): Promise<void>

  async runTurn(prompt: Prompt): Promise<TurnResult> {
    if (this.closing) throw new SessionClosed()
    if (this.turn) throw new TurnInProgress()
    const turn = Promise.withResolvers<TurnResult>()
    this.turn = turn
    try {
      await this.startTurn(prompt)
      return await turn.promise
    } finally {
      this.turn = null
    }
  }

  async deliverNotice(text: string): Promise<NoticeDelivery> {
    if (this.closing || !this.turn) return NoticeDelivery.deferred
    return this.steer(text)
  }

  async interrupt(): Promise<void> {
    if (this.closing || !this.turn) return
    await this.interruptTurn()
  }

  close(): Promise<void> {
    this.closing ??= this.closeOnce()
    return this.closing
  }

  ended(): Promise<void> {
    return this.end.promise
  }

  protected emit(event: SessionEvent): void {
    this.observer.event(event)
  }

  protected endTurn(result: TurnResult): void {
    this.emit({ kind: SessionEventKind.turnEnded, result })
    this.turn?.resolve(result)
  }

  /** The agent's process ended on its own: the running turn fails and the session closes. */
  protected lost(): void {
    if (this.turn) this.endTurn(TurnResults.failed('The agent process ended.'))
    void this.close()
  }

  private async closeOnce(): Promise<void> {
    await this.shutdown()
    this.turn?.resolve(TurnResults.failed('The session was closed.'))
    this.end.resolve()
  }
}
