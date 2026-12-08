import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeMemoryFlushSchema } from './knowledge-memory-flush'
import { z } from 'zod'

const botId = lazyZodSchema(() => z.string().min(1).max(200))
const sessionId = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{8,128}$/))
export const knowledgeDelegationSchema = lazyZodSchema(() =>
  z.strictObject({
    format: z.literal('knowledge-delegation-v1'),
    rootSessionId: sessionId,
    rootTurnKey: z.string().min(1).max(4096).nullable(),
    writesEnabled: z.boolean(),
    memoryFlush: knowledgeMemoryFlushSchema.optional(),
    audience: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('owner-private'), botId, sessionId }),
      z.strictObject({
        kind: z.literal('conversation'),
        botId,
        sessionId: z.uuid(),
        sessionKey: z.string().min(1).max(4096)
      })
    ])
  })
)
export type KnowledgeDelegation = z.infer<typeof knowledgeDelegationSchema>

export function parseKnowledgeDelegation(
  value: string | null | undefined
): KnowledgeDelegation | null {
  if (value === null || value === undefined) {
    return null
  }
  try {
    return knowledgeDelegationSchema.parse(JSON.parse(value))
  } catch {
    throw new Error(
      'Knowledge worker delegation is invalid; start a fresh worker from its bot conversation'
    )
  }
}

export function continueKnowledgeDelegation(
  original: KnowledgeDelegation | null,
  incoming: KnowledgeDelegation | null
): KnowledgeDelegation | null {
  if (!original || !incoming) {
    return null
  }
  const prior = original.audience
  const next = incoming.audience
  if (
    prior.botId !== next.botId ||
    (prior.kind === 'owner-private' && next.kind !== 'owner-private') ||
    (prior.kind === 'conversation' &&
      next.kind === 'conversation' &&
      (prior.sessionId !== next.sessionId || prior.sessionKey !== next.sessionKey))
  ) {
    throw new Error(
      'Knowledge worker scope changed; start a fresh worker instead of reusing this conversation'
    )
  }
  const memoryFlush = original.memoryFlush ?? incoming.memoryFlush
  return {
    ...original,
    ...(memoryFlush ? { memoryFlush } : {}),
    writesEnabled: original.writesEnabled && incoming.writesEnabled
  }
}

export function knowledgeDelegationJson(value: KnowledgeDelegation | undefined): string | null {
  return value ? JSON.stringify(knowledgeDelegationSchema.parse(value)) : null
}
