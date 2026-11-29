import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentKind, agentFor } from '@selan/agent-runtime'

test('the model picks the agent: a GPT anywhere in the id, o* and codex-* run on Codex', () => {
  for (const model of ['gpt-5.5', 'claude-selan-openai-gpt-6-2-sol', 'GPT-6', 'o4-mini', 'codex-mini-latest'])
    assert.equal(agentFor(model), AgentKind.codex, model)
  for (const model of ['claude-opus-5-5', 'opus', 'claude-selan-kimi-k3-1-pro', 'gemini-4'])
    assert.equal(agentFor(model), AgentKind.claude, model)
})
