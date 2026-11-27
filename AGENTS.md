# agent-runtime

One session interface (`createRuntime` → `open` → `runTurn`) over two real agents: Claude Code through the
Claude Agent SDK and Codex through `codex app-server`. `README.md` has the contract and the usage;
`docs/usage.html` the walkthrough. This file is what a session needs before editing.

## Checks

Node 26 (`.node-version`), npm.

```sh
npm ci
npm test       # both agents from source, run by Node itself (no compiler), against a loopback provider endpoint
npm run build  # rm -rf dist && tsc; also what typecheck means here
npm run e2e    # the packed package: strict tsc of the tests, then the tests with 100% coverage of dist required
```

There is no linter or formatter. Run `npm test` and `npm run e2e` before every push: CI's one job is `e2e`
(GitLab, as the `node` user) and the GitHub workflow runs it on macOS and Linux.

## Rules

- **Tests drive the real Claude Code and Codex binaries**, pointed at a fixture endpoint (`test/support/fixture.ts`)
  with SSE answers, never a mock of the agent. Both agents go through the same steps in `test/support/scenario.ts`;
  a test file holds only its agent's binary and wire format. A new behaviour is a step there, run on both.
- **Coverage of `dist` must stay 100%.** Code that guards against a Codex newer than the pinned one sits inside
  `node:coverage disable` with the reason beside it; nothing else is excluded.
- **Imports have no file extensions and use the `#` subpath imports** (`#session`, `#codex/app-server`,
  `#test/…`), resolved by `package.json`'s `imports`. A relative `./x.ts` import breaks the packed build.
- **Only erasable TypeScript** (`erasableSyntaxOnly`): no `enum`, no parameter properties, no `namespace`.
  Node strips the types, so a construct that needs a compiler fails at run time, not in the editor.
- **Dependency versions are pinned exactly**, the agents' too (`@anthropic-ai/claude-agent-sdk`, `@openai/codex`):
  the wire shapes `src/codex/protocol.ts` parses are the pinned version's. Bump the pin and the README line together.
- **Secrets go in on stdin** (`initialize`, thread config), never on a command line or into the agent's `env`
  beyond what the caller passed. Both agents run with every permission, so the library is not a sandbox.
- **`close` must leave no process behind.** A change to a session's lifecycle is checked by the tests that
  assert the agent process has ended, not by reading the code.
