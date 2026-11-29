import type { Options as ClaudeOptions } from '@anthropic-ai/claude-agent-sdk'
import type { CodexOptions } from '@openai/codex-sdk'
import { AgentNotConfigured } from '#errors'
import { AgentKind, type AgentRuntime, type AgentSession, type SessionOptions } from '#session'
import { ClaudeRuntime } from '#claude/claude-runtime'
import { CodexRuntime } from '#codex/codex-runtime'

/** The whole environment an agent gets, its home named: nothing is inherited from this process. */
export type AgentEnv<Home extends string> = Readonly<Record<Home, string>> & Readonly<Record<string, string>>

/**
 * Where an agent's model is, how it signs in, and its own SDK's options for everything else. `token` is asked for
 * each time a session starts, so a key that changed reaches the next session.
 */
export type Provider<Options> = Readonly<{ baseUrl: string; token: () => Promise<string>; options: Options }>

export type ClaudeProvider = Provider<ClaudeOptions & Readonly<{ env: AgentEnv<'HOME'> }>>
export type CodexProvider = Provider<Pick<CodexOptions, 'codexPathOverride'> & Readonly<{ env: AgentEnv<'CODEX_HOME'> }>>

/** A provider per agent, or null for an agent this runtime does not run. */
export type AgentProviders = Readonly<{ claude: ClaudeProvider | null; codex: CodexProvider | null }>

/**
 * OpenAI's models run on Codex; every other model, Claude Code's aliases included, on Claude Code. A GPT is named
 * anywhere in the id, since a gateway may put its own words around it (`claude-selan-openai-gpt-6-sol`).
 */
const OPENAI_MODEL = /gpt|^o\d|^codex-/i

export function agentFor(model: string): AgentKind {
  return OPENAI_MODEL.test(model) ? AgentKind.codex : AgentKind.claude
}

class Runtime implements AgentRuntime {
  private readonly agents: Readonly<Record<AgentKind, AgentRuntime | null>>

  constructor(providers: AgentProviders) {
    this.agents = {
      claude: providers.claude === null ? null : new ClaudeRuntime(providers.claude),
      codex: providers.codex === null ? null : new CodexRuntime(providers.codex),
    }
  }

  async open(session: SessionOptions): Promise<AgentSession> {
    const kind = agentFor(session.model)
    const agent = this.agents[kind]
    if (agent === null) throw new AgentNotConfigured(kind)
    return agent.open(session)
  }
}

/** One runtime for both agents: a session runs on the agent its model belongs to. */
export function createRuntime(providers: AgentProviders): AgentRuntime {
  return new Runtime(providers)
}
