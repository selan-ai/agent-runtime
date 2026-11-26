import { TurnEnding, type TurnResult } from '#session'

export const TurnResults = {
  completed: (reply: string): TurnResult => ({ kind: TurnEnding.completed, reply }),
  interrupted: (): TurnResult => ({ kind: TurnEnding.interrupted }),
  failed: (reason: string): TurnResult => ({ kind: TurnEnding.failed, reason }),
} as const
