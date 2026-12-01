import * as z from 'zod'
import { BotNameSchema } from '../bot-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BOT_GROUP_TEAM_STATUSES = ['provisioning', 'ready', 'partial', 'failed'] as const
export const BOT_GROUP_TEAM_MEMBER_STATUSES = ['pending', 'created', 'failed', 'skipped'] as const
export const BOT_GROUP_TEAM_ROOM_STATUSES = ['pending', 'created', 'failed'] as const

export const BotGroupTeamMemberSchema = lazyZodSchema(() =>
  z.object({
    key: z.string().min(1).max(64),
    botTemplateId: z.string().min(1).max(64),
    botId: z.string().min(1).optional(),
    botName: BotNameSchema,
    status: z.enum(BOT_GROUP_TEAM_MEMBER_STATUSES),
    error: z.string().max(2000).optional()
  })
)

export const BotGroupTeamRoomSchema = lazyZodSchema(() =>
  z.object({
    key: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(80).optional(),
    threadId: z.string().min(1).optional(),
    status: z.enum(BOT_GROUP_TEAM_ROOM_STATUSES),
    error: z.string().max(2000).optional()
  })
)

export const BotGroupTeamErrorSchema = lazyZodSchema(() =>
  z.object({
    step: z.enum(['bot', 'group', 'room']),
    key: z.string().min(1).max(64).optional(),
    message: z.string().min(1).max(2000)
  })
)

export const BotGroupTeamSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    requestId: z.string().min(1).max(128),
    templateId: z.string().min(1).max(64),
    templateVersion: z.number().int().positive(),
    name: BotNameSchema,
    status: z.enum(BOT_GROUP_TEAM_STATUSES),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    mainGroupId: z.string().min(1).optional(),
    groupIds: z.array(z.string().min(1)).max(32),
    members: z.array(BotGroupTeamMemberSchema).min(1).max(32),
    rooms: z.array(BotGroupTeamRoomSchema).min(1).max(32),
    lastError: BotGroupTeamErrorSchema.optional()
  })
)

export const BotGroupTeamCreate = lazyZodSchema(() =>
  z.object({
    templateId: z.string().min(1).max(64),
    templateVersion: z.number().int().positive(),
    name: BotNameSchema,
    clientRequestId: z.string().min(1).max(128),
    members: z
      .array(
        z.object({
          key: z.string().min(1).max(64),
          enabled: z.boolean().optional(),
          name: BotNameSchema.optional()
        })
      )
      .max(32)
      .optional(),
    rooms: z
      .array(
        z.object({
          key: z.string().min(1).max(64),
          enabled: z.boolean().optional(),
          name: z.string().trim().min(1).max(80).optional()
        })
      )
      .max(32)
      .optional()
  })
)

export const BotGroupTeamRetry = lazyZodSchema(() => z.object({ teamId: z.string().min(1) }))

export const BotGroupTeamDelete = lazyZodSchema(() => z.object({ teamId: z.string().min(1) }))

export type BotGroupTeam = z.infer<typeof BotGroupTeamSchema>
export type BotGroupTeamMember = z.infer<typeof BotGroupTeamMemberSchema>
export type BotGroupTeamRoom = z.infer<typeof BotGroupTeamRoomSchema>
export type BotGroupTeamError = z.infer<typeof BotGroupTeamErrorSchema>
export type BotGroupTeamCreateParams = z.infer<typeof BotGroupTeamCreate>
export type BotGroupTeamRetryParams = z.infer<typeof BotGroupTeamRetry>
export type BotGroupTeamDeleteParams = z.infer<typeof BotGroupTeamDelete>
