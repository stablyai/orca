import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PrepareCodexForWslPaneParams = lazyZodSchema(() =>
  z
    .object({
      codexHome: z.string().max(4_096),
      orcaCodexHome: z.string().max(4_096),
      wslDistro: z
        .string()
        .trim()
        .min(1)
        .max(255)
        .regex(/^[^\\/\r\n]+$/)
    })
    .strict()
)

export const AgentHookDecideParams = lazyZodSchema(() =>
  z
    .object({
      agent: z.string().max(64),
      decision: z.enum(['granted', 'declined'])
    })
    .strict()
)

export const AgentHookQuestionParams = lazyZodSchema(() =>
  z.object({ agent: z.string().max(64) }).strict()
)

export const AgentHookAnswerParams = lazyZodSchema(() =>
  z
    .object({
      agent: z.string().max(64),
      choice: z.enum(['install', 'install-all', 'not-now', 'dont-ask-again'])
    })
    .strict()
)

export const AgentHookAnswerOpenQuestionParams = lazyZodSchema(() =>
  z
    .object({
      // Left out to answer for every agent on the host; Install alone always names one.
      agent: z.string().max(64).optional(),
      choice: z.enum(['install', 'install-all', 'not-now', 'dont-ask-again']),
      questionId: z.string().max(64).optional()
    })
    .strict()
    .refine((params) => params.choice !== 'install' || params.agent !== undefined)
)
