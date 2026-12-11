import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { BotGroupMessage } from './bot-group-schema'

export const BotGroupDisplayPlacementSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('attach'),
      messageId: z.string().min(1),
      operationId: z.string().min(1).optional()
    }),
    z.object({ kind: z.literal('root') })
  ])
)

export type BotGroupDisplayPlacement = z.infer<typeof BotGroupDisplayPlacementSchema>

export type BotGroupDisplayParent = Extract<BotGroupDisplayPlacement, { kind: 'attach' }>

type Room = Pick<BotGroupMessage, 'groupId' | 'threadId'>

export function sameBotGroupRoom(left: Room, right: Room): boolean {
  return left.groupId === right.groupId && left.threadId === right.threadId
}

export function botGroupDisplayParent(
  message: BotGroupMessage,
  byOperation: (operationId: string) => BotGroupMessage | null | undefined
): BotGroupDisplayParent | undefined {
  if (message.displayPlacement) {
    return message.displayPlacement.kind === 'attach' ? message.displayPlacement : undefined
  }
  if (message.id.startsWith('handoff:')) {
    const operationId = message.id.slice('handoff:'.length, message.id.lastIndexOf(':'))
    const source = operationId ? byOperation(operationId) : undefined
    if (
      source &&
      source.id !== message.id &&
      sameBotGroupRoom(source, message) &&
      (source.reportOperationId === operationId ||
        source.turns.some((turn) => turn.operationId === operationId))
    ) {
      return { kind: 'attach', messageId: source.id, operationId }
    }
  }
  if (message.rootRequestId && message.rootRequestId !== message.id) {
    return { kind: 'attach', messageId: message.rootRequestId }
  }
  return undefined
}
