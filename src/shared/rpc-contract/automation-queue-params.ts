import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'
import { MAX_AUTOMATION_QUEUE_ITEMS } from '../automations/queue/automation-queue-types'

const MAX_LABEL = 120
const MAX_TEXT = 2_000

const QueueText = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => value.trim())
    .optional()

export const AutomationQueueTarget = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing automation id')
  })
)

export const AutomationQueueAdd = lazyZodSchema(() =>
  AutomationQueueTarget.extend({
    label: requiredString('Missing queue item label').pipe(
      z.string().trim().min(1, 'Missing queue item label').max(MAX_LABEL, 'Label is too long')
    ),
    title: QueueText(MAX_TEXT),
    note: QueueText(MAX_TEXT),
    repo: QueueText(MAX_LABEL),
    worktreeId: QueueText(MAX_TEXT),
    source: z.enum(['resume', 'todo']).optional(),
    /** Insert at this position; omitted appends. */
    index: z.number().int().min(0).max(MAX_AUTOMATION_QUEUE_ITEMS).optional()
  })
)

export const AutomationQueueItemTarget = lazyZodSchema(() =>
  AutomationQueueTarget.extend({
    itemId: requiredString('Missing queue item id')
  })
)

export const AutomationQueueMove = lazyZodSchema(() =>
  AutomationQueueItemTarget.extend({
    index: z.number({ message: 'Missing target index' }).int().min(0)
  })
)

export const AutomationQueueStopFlow = lazyZodSchema(() =>
  AutomationQueueTarget.extend({
    flowId: requiredString('Missing flow id')
  })
)
