import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { knowledgeDelegationSchema, type KnowledgeDelegation } from './knowledge-delegation'
import { z } from 'zod'

export const knowledgeFederatedOriginSchema = lazyZodSchema(() =>
  z.strictObject({
    format: z.literal('knowledge-federated-origin-v1'),
    homeDispatchId: z.string().min(1).max(200),
    homeRunId: z.string().min(1).max(200),
    homePeerFingerprint: z.string().min(1).max(256),
    runtimeEpoch: z.string().min(1).max(256),
    attachmentGeneration: z.number().int().nonnegative(),
    delegation: knowledgeDelegationSchema
  })
)
export type KnowledgeFederatedOrigin = z.infer<typeof knowledgeFederatedOriginSchema>

export function parseKnowledgeFederatedOrigin(value: unknown): KnowledgeFederatedOrigin | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'string') {
    throw new Error('Knowledge federated origin has an invalid representation')
  }
  return knowledgeFederatedOriginSchema.parse(JSON.parse(value))
}

export function sameKnowledgeFederatedAudience(
  a: KnowledgeDelegation,
  b: KnowledgeDelegation
): boolean {
  const { writesEnabled: _a, ...first } = a
  const { writesEnabled: _b, ...second } = b
  return JSON.stringify(first) === JSON.stringify(second)
}
