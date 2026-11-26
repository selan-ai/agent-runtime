import type { AgentRuntime, AgentSession, SessionOptions } from '#session'
import type { ClaudeProvider } from '#runtime'
import { ClaudeSession } from '#claude/claude-session'

/** Claude Code through the Claude Agent SDK. */
export class ClaudeRuntime implements AgentRuntime {
  private readonly provider: ClaudeProvider

  constructor(provider: ClaudeProvider) {
    this.provider = provider
  }

  open(session: SessionOptions): Promise<AgentSession> {
    return ClaudeSession.open({ provider: this.provider, session })
  }
}
