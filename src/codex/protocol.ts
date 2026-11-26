import { z } from 'zod'

/**
 * The parts of `codex app-server`'s messages this library reads, as Codex 0.172.0 sends them
 * (`codex app-server generate-ts`). Fields not named here are ignored, so a Codex that adds some still parses.
 */

/** A request from Codex (`id` and `method`), a notification (`method` alone) or an answer to ours (`id` alone). */
export const RpcMessage = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number() }).optional(),
})
export type RpcMessage = z.infer<typeof RpcMessage>

/** One line of Codex's stdout. Zod does not catch what `JSON.parse` throws, so a line that is not JSON is made an issue here. */
export const RpcLine = z.string()
  .transform((line, ctx) => {
    try {
      return JSON.parse(line)
    }
    // Codex 0.172.0 writes nothing but JSON lines to its stdout: this is for one that does not.
    /* node:coverage disable */
    catch {
      ctx.addIssue({ code: 'custom', message: 'Not JSON.' })
      return z.NEVER
    }
    /* node:coverage enable */
  })
  .pipe(RpcMessage)

/** The answer to `thread/start` and `thread/resume`. */
export const ThreadOpened = z.object({ thread: z.object({ id: z.string(), path: z.string() }) })

/** The answer to `mcpServerStatus/list`. */
export const McpServerList = z.object({
  data: z.array(z.object({ name: z.string(), runtimeStatus: z.string().nullable() })),
})

/** The answer to `turn/start`. */
export const TurnOpened = z.object({ turn: z.object({ id: z.string() }) })

/** `turn/completed` */
export const TurnCompleted = z.object({ threadId: z.string(), turn: z.object({ status: z.string() }) })

/** `item/completed` for the agent's own message; every other item fails this and is ignored. */
export const AgentMessageCompleted = z.object({
  threadId: z.string(),
  item: z.object({ type: z.literal('agentMessage'), text: z.string() }),
})
