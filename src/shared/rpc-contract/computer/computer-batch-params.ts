import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  COMPUTER_BATCH_MAX_STEPS,
  COMPUTER_BATCH_TYPE_BUDGET_CHARS,
  COMPUTER_BATCH_WAIT_BUDGET_MS,
  COMPUTER_BATCH_WAIT_MAX_MS
} from '../../computer/computer-batch-types'

const DEFAULT_WAIT_MS = 5_000

function batchTarget() {
  return z.union([
    z.object({ index: z.number().int().nonnegative() }).strict(),
    z.object({ x: z.number().finite(), y: z.number().finite() }).strict()
  ])
}

function batchStep() {
  const app = z.string().min(1).optional()
  const index = z.number().int().nonnegative()
  return z.discriminatedUnion('do', [
    z.object({ do: z.literal('observe'), app }).strict(),
    z
      .object({
        do: z.literal('click'),
        app,
        at: batchTarget(),
        button: z.enum(['left', 'right', 'middle']).optional(),
        // The helper clicks at most three times; more must fail here, before any step runs.
        count: z.number().int().positive().max(3).optional(),
        hold: z.array(z.string().min(1)).max(4).optional()
      })
      .strict(),
    z
      .object({ do: z.literal('type'), app, text: z.string().min(1), into: index.optional() })
      .strict(),
    z.object({ do: z.literal('key'), app, combo: z.string().min(1) }).strict(),
    z.object({ do: z.literal('paste'), app, text: z.string().min(1) }).strict(),
    z.object({ do: z.literal('set'), app, index, value: z.string() }).strict(),
    z
      .object({
        do: z.literal('scroll'),
        app,
        at: batchTarget(),
        dir: z.enum(['up', 'down', 'left', 'right']),
        pages: z.number().positive().optional()
      })
      .strict(),
    z.object({ do: z.literal('drag'), app, from: batchTarget(), to: batchTarget() }).strict(),
    z.object({ do: z.literal('secondary'), app, index, action: z.string().min(1) }).strict(),
    z
      .object({
        do: z.literal('wait'),
        app,
        until: z
          .object({
            text: z.string().min(1).optional(),
            windowTitle: z.string().min(1).optional(),
            gone: z.boolean().optional()
          })
          .strict()
          .refine((until) => until.text !== undefined || until.windowTitle !== undefined, {
            message: 'wait needs until.text or until.windowTitle'
          }),
        timeoutMs: z.number().int().positive().max(COMPUTER_BATCH_WAIT_MAX_MS).optional()
      })
      .strict(),
    z.object({ do: z.literal('launch'), app }).strict()
  ])
}

export const ComputerRunStepsParams = lazyZodSchema(() =>
  z
    .object({
      runId: z.string().min(1).max(128).optional(),
      session: z.string().min(1).optional(),
      worktree: z.string().min(1).optional(),
      app: z.string().min(1).optional(),
      windowId: z.number().int().nonnegative().optional(),
      steps: z.array(batchStep()).min(1).max(COMPUTER_BATCH_MAX_STEPS),
      say: z.string().max(200).optional(),
      after: z
        .object({
          tree: z.enum(['diff', 'full', 'none']).optional(),
          image: z
            .union([
              z.boolean(),
              z
                .object({
                  maxEdge: z.number().int().positive().optional(),
                  format: z.enum(['jpeg', 'png']).optional(),
                  scale: z.number().positive().finite().optional()
                })
                .strict()
            ])
            .optional()
        })
        .strict()
        .optional(),
      settleMaxMs: z.number().int().nonnegative().max(1_500).optional()
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.session !== undefined && value.worktree !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'Computer-use targeting accepts either session or worktree, not both'
        })
      }
      let waitMs = 0
      let typedChars = 0
      for (const [index, step] of value.steps.entries()) {
        if (step.app === undefined && value.app === undefined) {
          ctx.addIssue({
            code: 'custom',
            message: `Step ${index} has no app and the batch names none`
          })
        }
        if (step.do === 'wait') {
          waitMs += step.timeoutMs ?? DEFAULT_WAIT_MS
        }
        if (step.do === 'type') {
          typedChars += step.text.length
        }
        // The helper drags between two elements or two points, not from one kind to the other.
        if (step.do === 'drag' && 'index' in step.from !== 'index' in step.to) {
          ctx.addIssue({
            code: 'custom',
            message: `Step ${index}: drag needs both ends as element indexes or both as coordinates`
          })
        }
      }
      if (typedChars > COMPUTER_BATCH_TYPE_BUDGET_CHARS) {
        ctx.addIssue({
          code: 'custom',
          message: `The type steps add up to ${typedChars} characters; one batch may type ${COMPUTER_BATCH_TYPE_BUDGET_CHARS} at most. Use paste for long text`
        })
      }
      if (waitMs > COMPUTER_BATCH_WAIT_BUDGET_MS) {
        ctx.addIssue({
          code: 'custom',
          message: `The wait steps add up to ${waitMs} ms; one batch may wait ${COMPUTER_BATCH_WAIT_BUDGET_MS} ms at most`
        })
      }
    })
)

export const ComputerCancelRunParams = lazyZodSchema(() =>
  z.object({ runId: z.string().min(1).max(128).optional() }).strict()
)
