# agent-runtime

One session interface for two coding agents, for running them unattended from Node 26 (ESM):

- **Claude Code** through the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) (`@anthropic-ai/claude-agent-sdk` 0.3.332, Claude Code 2.1.332).
- **Codex** through `codex app-server` (Codex 0.172.0). Codex talks to the Responses API as it always does; `src/codex/protocol.ts` parses the few fields this library reads, as `codex app-server generate-ts` describes them.

Each session keeps one agent process for all its turns, so a running turn can take a notice, be interrupted, and report its MCP servers. Version 0.x: the interface may still change.

```sh
npm install @selan/agent-runtime
```

```ts
import { createRuntime, TurnEnding } from '@selan/agent-runtime'

const runtime = createRuntime({
  claude: { baseUrl: `${gateway}/anthropic`, token: currentToken, options: { env: { HOME: '/home/agent', PATH: '/usr/bin:/bin' } } },
  codex: { baseUrl: `${gateway}/openai/v1`, token: currentToken, options: { env: { HOME: '/home/agent', CODEX_HOME: '/home/agent/.codex', PATH: '/usr/bin:/bin' } } },
})

// The model picks the agent: OpenAI's models run on Codex, every other model on Claude Code.
const session = await runtime.open({
  cwd: '/workspace', model: 'gpt-5.5', effort: null, instructions: '', mcpServers: [], resume: null, observer: { event: console.log },
})
const result = await session.runTurn({ text: 'Reply OK.', images: [] })
await session.close()
```

Each agent's provider says where its model is (`baseUrl`), how it signs in (`token`, asked at each session's start) and takes that agent's own SDK options for everything else: the Claude Agent SDK's `Options`, the Codex SDK's `env` and `codexPathOverride`. `docs/usage.html` walks through all of it.

## Contract

| | Claude | Codex |
|---|---|---|
| `open` | `query()` with a streaming input, opened on its initialize answer | `initialize`, `thread/start` or `thread/resume` |
| `runTurn` | a user message with a uuid; its result is the one that names that uuid | `turn/start`, ends on the thread's `turn/completed` |
| `deliverNotice` | a user message while the turn runs | `turn/steer` with `expectedTurnId` |
| `interrupt` | `Query.interrupt()` | `turn/interrupt` |
| `mcpServers` / `reconnectMcpServer` | `mcpServerStatus()` / `reconnectMcpServer()` | `mcpServerStatus/list` / `config/mcpServer/reload` |
| `close` | end of input, then `Query.close()` after 5 s | end of stdin, then SIGKILL of the process group after at most 2 s |

- This library is not a sandbox: both agents run with every permission (`bypassPermissions`, `danger-full-access`), so run them where that is acceptable, as a user other than root (Claude Code refuses to skip permissions as root).
- `open` rejects with `OpenFailed` when the agent cannot start or the session to resume does not exist.
- One turn at a time: a second `runTurn` rejects with `TurnInProgress`; a turn after `close` with `SessionClosed`. A provider error ends the turn `failed`; an agent process that dies fails its turn and closes the session.
- A notice is `accepted` or `deferred`; a deferred one goes with the next prompt. A notice sent as a turn ends is answered in a turn of its own (Claude) or deferred (Codex); one the agent had not read when its turn is interrupted is answered in a turn of its own (Claude) or dropped (Codex).
- `effort` is `low` to `max`; Codex gets `xhigh` for `max`.
- A sub-agent's words are not the session's: Claude's carry a `parent_tool_use_id`, Codex's come on threads of their own. Codex tells the parent of a finished sub-agent inside the parent's next turn.
- The observer also gets every message the agent sends as it sends it (`native`: an Agent SDK message, or a Codex notification `{ method, params }`), for what this interface does not cover, such as a transcript or background work.
- MCP credentials and the system prompt go in on stdin (`initialize`, thread config), never on a command line.
- A server's `alwaysLoad` offers its tools from the first request, never behind the agent's tool search: Claude Code's `alwaysLoad` (which, the SDK says, also holds the start until that server connects, at most 5 s), Codex's `omit_tools_from = ["deferred"]` (Codex defers MCP tools for a model its catalog says can search tools, such as gpt-5.5). `false` leaves each agent's default.
- `history()` is the agent's own file for the session; `open({ resume: history })` writes it back under the agent's home, on any machine, and resumes in the same `cwd`.

## Compared with the Agent Client Protocol

[ACP](https://github.com/agentclientprotocol) is a protocol between an editor and a coding agent, with adapters for Claude Code and Codex. If you are building an editor, use it. This library is for a server that runs agents with nobody watching: an in-process TypeScript interface with notices into a running turn, turn results bound to the turn that asked, MCP server status and reconnects, and a close that leaves no process behind, each checked against the real Claude Code and Codex binaries.

## Checks

```sh
npm ci
npm test       # both agents from source, run by Node itself, against a local provider endpoint
npm run e2e    # the packed package: a strict TypeScript check of the tests, then the tests with 100% coverage of dist required
```

The tests run the real Claude Code and Codex binaries against a loopback endpoint that answers `/v1/messages` or `/v1/responses` with fixed SSE and serves an HTTP MCP server at `/mcp`. Each agent is pointed at it by its own configuration, with a key that is the fixture's alone, so no hosted model is called.

Both agents go through the same steps (`test/support/scenario.ts`); each test file holds only its agent's binary and wire format. The few lines that guard against a Codex newer than the pinned one are outside coverage (`node:coverage disable`), with the reason.

Imports have no file extensions: the code uses the package's `#` subpath imports (`#session`, `#codex/app-server`), which Node resolves from `package.json`. Only erasable TypeScript is written (`erasableSyntaxOnly`), so Node runs the sources without a compiler.

## License

Apache-2.0 (`LICENSE`, `NOTICE`). The Claude Agent SDK this library depends on is Anthropic's, under [its own terms](https://code.claude.com/docs/en/legal-and-compliance).
