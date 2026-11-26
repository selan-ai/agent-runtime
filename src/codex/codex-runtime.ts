import type { AgentRuntime, AgentSession, SessionOptions } from '#session'
import type { CodexProvider } from '#runtime'
import { CodexSession } from '#codex/codex-session'

/** Codex through `codex app-server`. */
export class CodexRuntime implements AgentRuntime {
  private readonly provider: CodexProvider

  constructor(provider: CodexProvider) {
    this.provider = provider
  }

  open(session: SessionOptions): Promise<AgentSession> {
    return CodexSession.open({ provider: this.provider, session })
  }
}
