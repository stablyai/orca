import * as z from 'zod'
import {
  BOT_SQUAD_MAX_COUNT,
  BOT_SQUAD_MAX_MEMBERS,
  BOT_SQUAD_NAME_MAX_LENGTH
} from '../bots/bot-squads'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotSquadRecordSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(BOT_SQUAD_NAME_MAX_LENGTH),
    memberKeys: z.array(z.string().min(1)).max(BOT_SQUAD_MAX_MEMBERS),
    groupKey: z.string().min(1).nullable().optional(),
    sidebarOrder: z.number().int().nonnegative().optional(),
    createdAt: z.number().finite()
  })
)

export const BotSquadsListSchema = lazyZodSchema(() =>
  z.array(BotSquadRecordSchema).max(BOT_SQUAD_MAX_COUNT)
)

export function createClientUiBotSidebarFields() {
  return {
    botChatFolds: z.record(z.string(), z.enum(['open', 'folded'])).optional(),
    botSquads: BotSquadsListSchema.optional(),
    botSquadFolds: z.record(z.string(), z.enum(['open', 'folded'])).optional()
  }
}

export const BotSquadCreateParams = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1).max(BOT_SQUAD_NAME_MAX_LENGTH),
    memberKeys: z.array(z.string().min(1)).max(BOT_SQUAD_MAX_MEMBERS).optional(),
    groupKey: z.string().min(1).nullable().optional()
  })
)

export const BotSquadRenameParams = lazyZodSchema(() =>
  z.object({
    squad: z.string().min(1),
    name: z.string().min(1).max(BOT_SQUAD_NAME_MAX_LENGTH)
  })
)

export const BotSquadDeleteParams = lazyZodSchema(() =>
  z.object({
    squad: z.string().min(1)
  })
)

export const BotSquadAssignParams = lazyZodSchema(() =>
  z.object({
    botKey: z.string().min(1),
    squad: z.string().min(1).nullable()
  })
)
