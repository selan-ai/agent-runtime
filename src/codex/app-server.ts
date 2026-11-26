import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import type { Readable, Writable } from 'node:stream'
import { RuntimeError } from '#errors'
import { RpcLine, type RpcMessage } from '#codex/protocol'

export class RequestRefused extends RuntimeError {
  constructor() {
    super('Codex refused the request.')
  }
}

export class ConnectionClosed extends RuntimeError {
  constructor() {
    super('The connection to Codex closed.')
  }
}

/** The binary, its arguments after `app-server`, and the whole environment it gets. */
export type AppServerLaunch = Readonly<{ executable: string; args: readonly string[]; env: Readonly<Record<string, string>> }>

export type AppServerEvents = Readonly<{
  notification: (method: string, params: unknown) => void
  /** The process ended without `stop`. */
  lost: () => void
}>

/** Codex asks before a risky step only under other approval policies, so nothing it asks is answered. */
const UNSUPPORTED = { code: -32601, message: 'Unsupported request.' }
const STOP_GRACE_MS = 2000
const OWN_GROUP = process.platform !== 'win32'

/**
 * A `codex app-server` process, spoken to in JSON-RPC 2.0 without the "jsonrpc" field, one message per line.
 * It lives as long as the session, so MCP servers, background terminals and the thread stay loaded between turns.
 * Its stderr is never read: it can quote credentials.
 */
export class AppServer {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>
  private readonly events: AppServerEvents
  private readonly pending = new Map<number, PromiseWithResolvers<unknown>>()
  private nextId = 1
  private connected = true
  private stopRequested = false
  private stopping: Promise<void> | null = null

  constructor(d: { launch: AppServerLaunch; cwd: string; events: AppServerEvents }) {
    this.events = d.events
    this.child = spawn(d.launch.executable, ['app-server', ...d.launch.args], {
      cwd: d.cwd, env: d.launch.env, detached: OWN_GROUP, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const disconnect = () => this.disconnect()
    this.child.on('error', disconnect)
    this.child.stdin.on('error', disconnect)
    createInterface({ input: this.child.stdout })
      .on('line', line => this.receive(line))
      .on('close', disconnect)
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: { name: 'agent-runtime', title: null, version: '0.0.0' }, capabilities: null })
    this.send({ method: 'initialized' })
  }

  /** Resolves with the answer's `result`, unread: whoever reads a field parses it. */
  request(method: string, params: unknown): Promise<unknown> {
    if (!this.connected) return Promise.reject(new ConnectionClosed())
    const id = this.nextId++
    const answer = Promise.withResolvers<unknown>()
    this.pending.set(id, answer)
    this.send({ id, method, params })
    return answer.promise
  }

  stop(): Promise<void> {
    this.stopRequested = true
    this.stopping ??= this.stopOnce()
    return this.stopping
  }

  private send(message: object): void {
    if (this.connected) this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private receive(line: string): void {
    const message = RpcLine.safeParse(line)
    // Codex 0.172.0 writes only its protocol to stdout and, under approvalPolicy `never`, asks us nothing.
    /* node:coverage disable */
    if (!message.success) return this.disconnect()
    const { id, method } = message.data
    if (method !== undefined && id !== undefined) return this.send({ id, error: UNSUPPORTED })
    /* node:coverage enable */
    if (method !== undefined) this.events.notification(method, message.data.params)
    else if (typeof id === 'number') this.settle(id, message.data)
  }

  private settle(id: number, message: RpcMessage): void {
    const answer = this.pending.get(id)
    this.pending.delete(id)
    if (message.error) answer?.reject(new RequestRefused())
    else answer?.resolve(message.result)
  }

  private disconnect(): void {
    if (!this.connected) return
    this.connected = false
    for (const answer of this.pending.values()) answer.reject(new ConnectionClosed())
    this.pending.clear()
    if (!this.stopRequested) this.events.lost()
  }

  /** End of input first, then the whole process group: Codex if it has not exited in time, and whatever it left running. */
  private async stopOnce(): Promise<void> {
    this.disconnect()
    this.child.stdin.end()
    await this.exited(STOP_GRACE_MS)
    this.killGroup()
    await this.exited(STOP_GRACE_MS)
  }

  private killGroup(): void {
    try {
      if (OWN_GROUP && this.child.pid) process.kill(-this.child.pid, 'SIGKILL')
      else this.child.kill('SIGKILL')
    } catch {
      // Nothing of the group is left.
    }
  }

  private async exited(ms: number): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    await Promise.race([once(this.child, 'exit'), delay(ms, undefined, { ref: false })])
  }
}
