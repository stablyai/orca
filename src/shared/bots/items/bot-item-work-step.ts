// One step of the work on an item, as its agents' progress is kept and shown.
import * as z from 'zod'
import { hostUnionArms } from '../../validation/zod-salvage'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

type BotItemWorkStepStatus = 'planned' | 'working' | 'completed' | 'failed' | 'stopped'

/** Who took a step: a worker by its Dispatch, or a subagent of the item's chat. */
export type BotItemWorkStepAgent = { kind: 'dispatch' | 'subagent'; ref: string }

export type BotItemWorkStep = {
  /** Also its order: a later step has a higher id. */
  id: number
  /** Null: a step of the item itself, no single agent's. */
  agent: BotItemWorkStepAgent | null
  text: string
  status: BotItemWorkStepStatus
  /** Null while it is only planned. */
  startedAt: number | null
  endedAt: number | null
}

export const BOT_ITEM_WORK_STEP_STATUSES = hostUnionArms<BotItemWorkStepStatus>({
  planned: true,
  working: true,
  completed: true,
  failed: true,
  stopped: true
})

export const BOT_ITEM_WORK_STEP_AGENT_KINDS = hostUnionArms<BotItemWorkStepAgent['kind']>({
  dispatch: true,
  subagent: true
})

export const BotItemWorkStepSchema: z.ZodType<BotItemWorkStep, unknown> = lazyZodSchema(() =>
  z.looseObject({
    id: z.number(),
    agent: z
      .looseObject({ kind: z.enum(BOT_ITEM_WORK_STEP_AGENT_KINDS), ref: z.string() })
      .nullable(),
    text: z.string(),
    status: z.enum(BOT_ITEM_WORK_STEP_STATUSES),
    startedAt: z.number().nullable(),
    endedAt: z.number().nullable()
  })
)
