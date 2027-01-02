import * as z from 'zod'
import {
  BOT_SHARED_LESSON_LIMITS,
  BOT_SHARED_LESSON_STATUSES
} from '../bots/lessons/bot-shared-lesson'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString, requiredString } from './rpc-param-primitives'

const callerFields = {
  botToken: OptionalString,
  callerSessionId: OptionalString
}

const trimmedRequired = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `Missing ${label}`)
    .max(max, `${label} must be at most ${max} characters`)

const trimmedOptional = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} cannot be blank`)
    .max(max, `${label} must be at most ${max} characters`)
    .optional()

const sourceItemIdSchema = () =>
  z
    .union([
      z.number().int().positive('Item id must be a positive integer'),
      z
        .string()
        .trim()
        .min(1, 'Item id cannot be blank')
        .max(BOT_SHARED_LESSON_LIMITS.sourceItemId, 'Item id is too long')
    ])
    .optional()

export const BotLessonsPropose = lazyZodSchema(() =>
  z.object({
    title: trimmedRequired(BOT_SHARED_LESSON_LIMITS.title, 'title'),
    body: trimmedRequired(BOT_SHARED_LESSON_LIMITS.body, 'body'),
    whenToUse: trimmedRequired(BOT_SHARED_LESSON_LIMITS.whenToUse, 'whenToUse'),
    targetBotIds: z.array(requiredString('Invalid target bot id')).optional(),
    sourceBotId: OptionalString,
    sourceTask: trimmedOptional(BOT_SHARED_LESSON_LIMITS.sourceTask, 'sourceTask'),
    sourceItemId: sourceItemIdSchema(),
    ...callerFields
  })
)

export const BotLessonsList = lazyZodSchema(() =>
  z.object({
    status: z.enum(BOT_SHARED_LESSON_STATUSES).optional(),
    targetBotId: OptionalString,
    sourceBotId: OptionalString,
    ...callerFields
  })
)

export const BotLessonsGet = lazyZodSchema(() =>
  z.object({
    lessonId: requiredString('Missing lesson id'),
    ...callerFields
  })
)

export const BotLessonsApprove = lazyZodSchema(() =>
  z.object({
    lessonId: requiredString('Missing lesson id'),
    targetBotIds: z
      .array(requiredString('Invalid target bot id'))
      .min(1, 'Select at least one bot to receive this lesson'),
    title: trimmedOptional(BOT_SHARED_LESSON_LIMITS.title, 'title'),
    body: trimmedOptional(BOT_SHARED_LESSON_LIMITS.body, 'body'),
    whenToUse: trimmedOptional(BOT_SHARED_LESSON_LIMITS.whenToUse, 'whenToUse'),
    ...callerFields
  })
)

export const BotLessonsDecline = lazyZodSchema(() =>
  z.object({
    lessonId: requiredString('Missing lesson id'),
    ...callerFields
  })
)

export const BotLessonsUpdate = lazyZodSchema(() =>
  z.object({
    lessonId: requiredString('Missing lesson id'),
    title: trimmedOptional(BOT_SHARED_LESSON_LIMITS.title, 'title'),
    body: trimmedOptional(BOT_SHARED_LESSON_LIMITS.body, 'body'),
    whenToUse: trimmedOptional(BOT_SHARED_LESSON_LIMITS.whenToUse, 'whenToUse'),
    targetBotIds: z.array(requiredString('Invalid target bot id')).optional(),
    ...callerFields
  })
)

export const BotLessonsWithdraw = lazyZodSchema(() =>
  z.object({
    lessonId: requiredString('Missing lesson id'),
    ...callerFields
  })
)
