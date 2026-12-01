import * as z from 'zod'
import {
  BOT_SQUAD_MAX_COUNT,
  BOT_SQUAD_MAX_MEMBERS,
  BOT_SQUAD_NAME_MAX_LENGTH,
  normalizeBotSquadFolds,
  normalizeBotSquadName,
  normalizeBotSquads
} from '../bots/bot-squads'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const DISALLOWED_CHARS = /[\p{Cc}\p{Cf}]/u
const DISALLOWED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const SquadNameField = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(BOT_SQUAD_NAME_MAX_LENGTH)
    .refine((value) => normalizeBotSquadName(value) !== null, 'Invalid squad name')
)

const SquadKeyField = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => !DISALLOWED_KEYS.has(value) && !DISALLOWED_CHARS.test(value),
      'Invalid squad key'
    )
)

export const BotSquadRecordSchema = lazyZodSchema(() =>
  z.object({
    id: SquadKeyField,
    name: SquadNameField,
    memberKeys: z.array(SquadKeyField).max(BOT_SQUAD_MAX_MEMBERS),
    groupKey: SquadKeyField.nullable().optional(),
    sidebarOrder: z.number().int().nonnegative().optional(),
    createdAt: z.number().finite()
  })
)

export const BotSquadsListSchema = lazyZodSchema(() =>
  z
    .array(BotSquadRecordSchema)
    .max(BOT_SQUAD_MAX_COUNT)
    .transform((squads) => normalizeBotSquads(squads))
)

export function createClientUiBotSidebarFields() {
  return {
    botChatFolds: z.record(z.string(), z.enum(['open', 'folded'])).optional(),
    botSquads: BotSquadsListSchema.optional(),
    botSquadFolds: z
      .record(z.string(), z.enum(['open', 'folded']))
      .transform((folds) => normalizeBotSquadFolds(folds))
      .optional()
  }
}

export const BotSquadCreateParams = lazyZodSchema(() =>
  z.object({
    name: SquadNameField,
    memberKeys: z.array(SquadKeyField).max(BOT_SQUAD_MAX_MEMBERS).optional(),
    groupKey: SquadKeyField.nullable().optional()
  })
)

export const BotSquadRenameParams = lazyZodSchema(() =>
  z.object({
    squad: z.string().trim().min(1),
    name: SquadNameField
  })
)

export const BotSquadDeleteParams = lazyZodSchema(() =>
  z.object({
    squad: z.string().trim().min(1)
  })
)

export const BotSquadAssignParams = lazyZodSchema(() =>
  z.object({
    botKey: SquadKeyField,
    squad: z.string().trim().min(1).nullable()
  })
)
