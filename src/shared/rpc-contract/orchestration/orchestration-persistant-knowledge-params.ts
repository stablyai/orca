import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'
export const PersistantKnowledgeCreateParams = lazyZodSchema(() =>
  z.object({
    scope: z.enum(['shared', 'project']),
    project: OptionalString,
    kind: z.enum(['preference', 'rule', 'lesson', 'decision']),
    title: requiredString('Missing title'),
    body: requiredString('Missing body'),
    source: OptionalString
  })
)
export const PersistantKnowledgeListParams = lazyZodSchema(() =>
  z.object({ project: OptionalString, includeArchived: z.boolean().optional() })
)
export const PersistantKnowledgeArchiveParams = lazyZodSchema(() =>
  z.object({ id: requiredString('Missing id'), expectedRevision: z.number().int().nonnegative() })
)
