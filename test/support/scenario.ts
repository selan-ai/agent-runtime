import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import {
  AgentNotConfigured, Effort, ImageType, OpenFailed, SessionClosed, TurnInProgress, createRuntime,
  type AgentProviders, type NoticeDelivery, type SessionOptions,
} from '@selan/agent-runtime'
import { Fixture, MCP_FIXTURE, REMOTE_MCP_TOKEN, Recorder, until, untilConnected } from '#test/support/fixture'

/** What differs between agents: their SDK options, their provider's wire format and their models. */
export interface Agent {
  name: string
  model: string
  /** A model of the other agent, which this agent's options do not cover. */
  otherModel: string
  /**
   * This agent's provider, pointed at the fixture with `home` as its home, and the other agent's null. `executable`
   * replaces the binary the SDK ships, when given. `toolSearch` turns the agent's tool search on where the provider
   * decides it (Claude Code's environment); Codex decides it by the model.
   */
  providers(d: {
    fixture: Fixture; home: string; token: () => Promise<string>; executable: string | null; toolSearch: boolean
  }): Promise<AgentProviders>
  /** A model for which, with `toolSearch`, the agent defers MCP tools behind its tool search. */
  toolSearchModel: string
  /** The MCP servers whose tools a provider request offers up front, and those it names as deferred behind tool search. */
  mcpExposure(body: string): Readonly<{ upFront: string[]; deferred: string[] }>
  /** The text a provider request ends on. */
  lastText(body: string): string
  /** The reasoning effort a provider request asks for, if any. */
  effortOf(body: string): string | null
  reply(res: ServerResponse, text: string): void
  /** A model turn that calls `tool` of the MCP server `server`. */
  callTool(res: ServerResponse, server: string, tool: string): void
  /** A model turn that hands `task` to a sub-agent of the agent's own. */
  delegate(res: ServerResponse, task: string): void
  /** A provider error the agent does not retry. */
  refuse(res: ServerResponse): void
  /** A notice sent as a turn ends: Claude answers it in a turn of its own, Codex refuses it for the next prompt. */
  lateNotice: NoticeDelivery
}

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const REPLIES = [['second question', 'second reply'], ['after interruption', 'after reply'], ['sub-agent task', 'sub-agent reply']] as const
const prompt = (text: string) => ({ text, images: [] })

/** The same steps for every agent, against the real binary and a provider endpoint on loopback. */
export function scenario(agent: Agent): void {
  test(agent.name, { timeout: 180_000 }, async t => {
    const held: ServerResponse[] = []
    const fixture = await Fixture.start(t, (body, res) => {
      const latest = agent.lastText(body)
      if (latest === 'held question') held.push(res)
      else if (latest === 'refuse this') agent.refuse(res)
      else if (latest === 'call the tool') agent.callTool(res, 'fixture', 'ping')
      else if (latest === 'delegate this') agent.delegate(res, 'sub-agent task')
      else agent.reply(res, REPLIES.find(([question]) => latest === question)?.[1] ?? 'first reply')
    })
    let tokens = 0
    const token = async () => `fixture-token-${++tokens}`
    const providers = (home: string, executable: string | null, toolSearch: boolean) =>
      agent.providers({ fixture, home: join(fixture.root, home), token, executable, toolSearch })
    const runtime = createRuntime(await providers('home', null, false))
    const recorder = new Recorder()
    const options: SessionOptions = {
      cwd: fixture.cwd, model: agent.model, effort: null, instructions: 'fixture instructions',
      mcpServers: [MCP_FIXTURE, fixture.remoteMcp], resume: null, observer: recorder,
    }
    const step = { timeout: 25_000 }

    await t.test("a model of an agent the runtime has no provider for is refused", step, async () => {
      await assert.rejects(runtime.open({ ...options, model: agent.otherModel }), AgentNotConfigured)
    })

    await t.test('an executable that does not exist is not opened', step, async () => {
      const missing = createRuntime(await providers('home', join(fixture.root, 'missing'), false))
      await assert.rejects(missing.open(options), OpenFailed)
    })

    const first = await runtime.open(options)
    t.after(() => first.close())

    await t.test('a turn completes and names its session', step, async () => {
      assert.deepEqual(await first.runTurn(prompt('first question')), { kind: 'completed', reply: 'first reply' })
      assert.ok(first.sessionId())
      assert.ok(recorder.events.some(event => event.kind === 'message' && event.text === 'first reply'))
      assert.ok(recorder.events.some(event => event.kind === 'native' && JSON.stringify(event.event).includes('first reply')))
      assert.ok(fixture.requestsWith('fixture instructions').length > 0, 'instructions reach the model')
    })
    const id = first.sessionId()

    await t.test("every request to the provider carries the session's token", step, async () => {
      assert.ok(fixture.providerAuthorizations.length > 0)
      for (const value of fixture.providerAuthorizations) assert.match(value ?? '', /^Bearer fixture-token-\d+$/)
    })

    await t.test('each session asks for its token', step, async () => {
      const before = tokens
      const session = await runtime.open(options)
      await session.close()
      assert.equal(tokens, before + 1)
    })

    await t.test('an image reaches the model', step, async () => {
      const result = await first.runTurn({ text: 'look at this', images: [{ type: ImageType.png, data: PNG }] })
      assert.equal(result.kind, 'completed')
      assert.ok(fixture.requestsWith(PNG.toString('base64')).length > 0)
    })

    await t.test('a provider error fails the turn', step, async () => {
      assert.equal((await first.runTurn(prompt('refuse this'))).kind, 'failed')
    })

    await t.test('MCP servers over stdio and HTTP connect and reconnect', step, async () => {
      await untilConnected(first, 'fixture', 10_000)
      await untilConnected(first, 'remote', 10_000)
      assert.ok(fixture.mcpAuthorizations.length > 0 && fixture.mcpAuthorizations.every(value => value === REMOTE_MCP_TOKEN))
      await first.reconnectMcpServer('fixture')
      await untilConnected(first, 'fixture', 10_000)
    })

    await t.test('the agent calls an MCP tool', step, async () => {
      assert.equal((await first.runTurn(prompt('call the tool'))).kind, 'completed')
      assert.ok(fixture.requestsWith('pong').length > 0, 'the tool answer reaches the model')
    })

    await t.test('a server that loads always offers its tools up front, the others wait behind tool search', step, async () => {
      const searching = createRuntime(await providers('searching', null, true))
      const servers = [
        { ...MCP_FIXTURE, name: 'loaded_stdio', alwaysLoad: true }, { ...MCP_FIXTURE, name: 'deferred_stdio' },
        { ...fixture.remoteMcp, name: 'loaded_http', alwaysLoad: true }, { ...fixture.remoteMcp, name: 'deferred_http' },
      ]
      const session = await searching.open({ ...options, model: agent.toolSearchModel, mcpServers: servers })
      try {
        // Each one connected first, so a server missing from the request is deferred, not still starting.
        for (const server of servers) await untilConnected(session, server.name, 10_000)
        assert.equal((await session.runTurn(prompt('which tools'))).kind, 'completed')
      } finally {
        await session.close()
      }
      const [request] = fixture.requestsWith('which tools')
      assert.ok(request)
      assert.deepEqual(agent.mcpExposure(request), { upFront: ['loaded_http', 'loaded_stdio'], deferred: ['deferred_http', 'deferred_stdio'] })
    })

    await t.test("a sub-agent's words are not the session's", step, async () => {
      assert.equal((await first.runTurn(prompt('delegate this'))).kind, 'completed')
      await until(() => fixture.requestsWith('sub-agent task').length > 1)
      // Codex tells the parent of a finished sub-agent inside the parent's next turn.
      assert.equal((await first.runTurn(prompt('after the sub-agent'))).kind, 'completed')
      assert.ok(!recorder.events.some(event => event.kind === 'message' && event.text === 'sub-agent reply'))
    })

    await t.test('close is repeatable and ends the session', step, async () => {
      const ended = first.ended()
      await Promise.all([first.close(), first.close()])
      await ended
      await assert.rejects(first.runTurn(prompt('closed')), SessionClosed)
    })
    const history = await first.history()

    await t.test('a history that is no session is not opened', step, async () => {
      const broken = { id: randomUUID(), data: new TextEncoder().encode('not a session\n') }
      await assert.rejects(runtime.open({ ...options, resume: broken }), OpenFailed)
    })

    const second = await runtime.open({ ...options, effort: Effort.high, resume: history })
    t.after(() => second.close())

    await t.test('a new process resumes the history', step, async () => {
      assert.deepEqual(await second.runTurn(prompt('second question')), { kind: 'completed', reply: 'second reply' })
      const resumed = fixture.requestsWith('second question').at(-1) ?? ''
      assert.ok(resumed.includes('first question') && resumed.includes('first reply'))
      assert.equal(second.sessionId(), id)
      assert.ok(fixture.requestsWith('second question').every(body => agent.effortOf(body) === 'high'))
    })

    await t.test('notices reach the model while a turn runs', step, async () => {
      const running = second.runTurn(prompt('held question'))
      assert.equal(await second.deliverNotice('a notice as the turn starts'), 'accepted')
      await until(() => held.length > 0)
      await assert.rejects(second.runTurn(prompt('overlap')), TurnInProgress)
      assert.equal(await second.deliverNotice('a notice while working'), 'accepted')
      agent.reply(held.shift()!, 'held reply')
      assert.equal((await running).kind, 'completed')
      await until(() => fixture.requestsWith('a notice as the turn starts').length > 0)
      await until(() => fixture.requestsWith('a notice while working').length > 0)
    })

    await t.test('a notice sent as the turn ends', step, async () => {
      let late: Promise<NoticeDelivery> | null = null
      recorder.react = event => {
        if (event.kind === 'turnEnded') late ??= second.deliverNotice('a notice as the turn ends')
      }
      await second.runTurn(prompt('second question'))
      recorder.react = null
      assert.equal(await late, agent.lateNotice)
    })

    await t.test('interrupt stops a running turn', step, async () => {
      const running = second.runTurn(prompt('held question'))
      await until(() => held.length > 0)
      await second.interrupt()
      assert.deepEqual(await running, { kind: 'interrupted' })
    })

    await t.test('the session goes on after an interruption', step, async () => {
      assert.deepEqual(await second.runTurn(prompt('after interruption')), { kind: 'completed', reply: 'after reply' })
      await second.interrupt()
      assert.equal(await second.deliverNotice('idle'), 'deferred')
    })

    await t.test('closing during a turn ends that turn', step, async () => {
      held.length = 0
      const running = second.runTurn(prompt('held question'))
      await until(() => held.length > 0)
      await second.close()
      assert.equal((await running).kind, 'failed')
    })

    await t.test('a session moved to another home resumes there', step, async () => {
      const elsewhere = createRuntime(await providers('elsewhere', null, false))
      const moved = await elsewhere.open({ ...options, resume: await second.history() })
      t.after(() => moved.close())
      assert.equal((await moved.runTurn(prompt('after the move'))).kind, 'completed')
      const resumed = fixture.requestsWith('after the move').at(-1) ?? ''
      assert.ok(resumed.includes('first question') && resumed.includes('after reply'))
      await moved.close()
    })

    await t.test('a server slower to start than the agent waits by default is waited for as long as it asks', { timeout: 90_000 }, async () => {
      const slow = { ...MCP_FIXTURE, name: 'slow', env: { FIXTURE_START_MS: '35000' }, waits: { startupMs: 45_000, toolMs: 45_000 } }
      const session = await runtime.open({ ...options, mcpServers: [slow] })
      try {
        await untilConnected(session, 'slow', 55_000)
      } finally {
        await session.close()
      }
      // And a session with none waits on nothing.
      await (await runtime.open({ ...options, mcpServers: [] })).close()
    })

    const third = await runtime.open({ ...options, resume: history })
    t.after(() => third.close())

    await t.test('an agent that dies fails its turn and closes the session', step, async () => {
      held.length = 0
      const running = third.runTurn(prompt('held question'))
      await until(() => held.length > 0)
      fixture.killAgent()
      assert.deepEqual(await running, { kind: 'failed', reason: 'The agent process ended.' })
      await third.ended()
      await assert.rejects(third.runTurn(prompt('after death')), SessionClosed)
      await assert.rejects(third.mcpServers())
    })
  })
}
