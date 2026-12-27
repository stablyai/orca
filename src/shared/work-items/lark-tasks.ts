import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

import { LARK_GUID } from './lark-links'

export const LarkTaskRequestSchema = lazyZodSchema(() => {
  const guid = z.string().regex(LARK_GUID)
  const page = { cursor: z.string().min(1).max(4096).optional() }
  const account = { account: z.string().min(1).max(512) }

  return z
    .discriminatedUnion('op', [
      z.object({ op: z.literal('status') }),
      z.object({ op: z.literal('lists'), query: z.string().trim().max(200), ...page }),
      z.object({ op: z.literal('list'), list: guid }),
      z.object({ op: z.literal('sections'), list: guid, ...page }),
      z.object({
        op: z.literal('tasks'),
        list: guid,
        section: guid.optional(),
        completed: z.boolean(),
        ...page
      }),
      z.object({ op: z.literal('detail'), task: guid }),
      z.object({
        op: z.literal('create'),
        ...account,
        list: guid,
        title: z.string().trim().min(1).max(3000),
        description: z.string().max(30000),
        due: z.iso.date().optional(),
        clientToken: guid
      }),
      z.object({ op: z.literal('complete'), ...account, task: guid, completed: z.boolean() })
    ])
    .and(
      z.object({
        profile: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.@ -]*$/u)
          .optional()
      })
    )
})

export type LarkTaskRequest = z.infer<typeof LarkTaskRequestSchema>
export type LarkTaskList = { guid: string; name: string }
export type LarkPage<T> = { items: T[]; cursor?: string }
export type LarkTask = {
  guid: string
  title: string
  completed: boolean
  due?: { timestamp: number; allDay: boolean }
}
export type LarkTaskDetail = LarkTask & {
  description: string
  number?: string
  assignees: string[]
  url?: string
}
export type LarkSession = { account: string; userName?: string }
export type LarkTaskData = {
  status: LarkSession
  lists: LarkPage<LarkTaskList>
  list: LarkTaskList
  sections: LarkPage<LarkTaskList>
  tasks: LarkPage<LarkTask>
  detail: LarkTaskDetail
  create: LarkTask
  complete: LarkTask
}
export type LarkError = 'missing-cli' | 'login' | 'permission' | 'not-found' | 'failed' | 'desktop'
export type LarkResult<T> = { ok: true; data: T } | { ok: false; errorCode: LarkError }
