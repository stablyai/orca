import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'
import { knowledgeSourceSchema } from './knowledge-source'
import { KNOWLEDGE_TIME_FIELDS } from './knowledge-temporal'
import { knowledgeVerificationRecordsSchema } from './knowledge-verification'
import {
  agentMemoryReadSchema,
  agentMemorySearchSchema
} from '../agent-memory/agent-memory-provider'

const paging = {
  limit: lazyZodSchema(() => z.number().int().min(1).max(50).default(20)),
  offset: lazyZodSchema(() => z.number().int().min(0).max(100_000).default(0)),
  snapshot: lazyZodSchema(() =>
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
  )
}
export const knowledgeTemporalFilters = {
  timeField: lazyZodSchema(() => z.enum(KNOWLEDGE_TIME_FIELDS).optional()),
  since: lazyZodSchema(() => z.string().min(10).max(40).optional()),
  until: lazyZodSchema(() => z.string().min(10).max(40).optional())
}
const filters = {
  ...knowledgeTemporalFilters,
  assertionOrigin: lazyZodSchema(() =>
    z.enum(['source', 'user_belief', 'agent_inference']).optional()
  ),
  lifecycle: lazyZodSchema(() => z.enum(['active', 'superseded', 'all']).optional()),
  kind: lazyZodSchema(() => z.enum(['page', 'claim', 'relationship']).optional()),
  type: lazyZodSchema(() => z.string().max(100).optional()),
  tag: lazyZodSchema(() => z.string().max(200).optional())
}
export const knowledgeQuerySchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('source_check'), source: knowledgeSourceSchema }),
    agentMemorySearchSchema.extend({ operation: z.literal('memory_search') }),
    agentMemoryReadSchema.extend({ operation: z.literal('memory_read') }),
    z.strictObject({ operation: z.literal('memory_status') }),
    z.strictObject({
      operation: z.literal('verify'),
      records: knowledgeVerificationRecordsSchema,
      ...paging,
      limit: z.number().int().min(1).max(100).default(20)
    }),
    z.strictObject({
      operation: z.literal('attachment'),
      id: z.string().min(1).max(200),
      evidenceIndex: z.number().int().nonnegative(),
      expectedHash: z.string().regex(/^[a-f0-9]{16,64}$/),
      offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(32 * 1024)
        .default(16 * 1024)
    }),
    z.strictObject({ operation: z.literal('status') }),
    z.strictObject({ operation: z.literal('ontology') }),
    z.strictObject({
      operation: z.literal('timeline'),
      mode: z.enum(['list', 'day', 'last_seen']).default('list'),
      ...knowledgeTemporalFilters,
      ...paging,
      limit: z.number().int().min(1).max(100).default(20),
      entity: z.string().min(1).max(200).optional(),
      kind: z.string().min(1).max(100).optional(),
      order: z.enum(['asc', 'desc']).default('desc'),
      eligibility: z.enum(['current', 'include_inactive']).default('current'),
      group: z.literal('source').optional(),
      date: z.string().length(10).optional(),
      week: z.boolean().default(false),
      timezone: z.string().min(1).max(100).default('UTC')
    }),
    z.strictObject({
      operation: z.literal('connections'),
      id: z.string().min(1).max(200),
      direction: z.enum(['incoming', 'outgoing', 'dependents', 'claims', 'links', 'backlinks']),
      ...paging,
      limit: z.number().int().min(1).max(100).default(20)
    }),
    z.strictObject({
      operation: z.literal('evidence_read'),
      id: z.string().min(1).max(200),
      evidenceIndex: z.number().int().nonnegative(),
      expectedHash: z.string().regex(/^[a-f0-9]{16,64}$/),
      offset: z.number().int().nonnegative().default(0),
      maxChars: z.number().int().min(2).max(3000).default(3000)
    }),
    z.strictObject({
      operation: z.literal('records'),
      ...paging,
      ...filters,
      query: z.string().max(500).optional()
    }),
    z.strictObject({ operation: z.literal('lookup'), query: z.string().min(1).max(200) }),
    z.strictObject({
      operation: z.literal('grep'),
      query: z.string().min(1).max(500),
      mode: z.enum(['default', 'all', 'any', 'phrase']).default('default'),
      ...paging,
      ...filters
    }),
    z.strictObject({
      operation: z.literal('record'),
      id: z.string().min(1).max(200),
      offset: z.number().int().nonnegative().default(0),
      maxChars: z.number().int().min(1).max(12000).default(12000),
      expectedHash: z
        .string()
        .regex(/^[a-f0-9]{16,64}$/)
        .optional()
    })
  ])
)
export type KnowledgeQuery = z.infer<typeof knowledgeQuerySchema>

export type KnowledgeListRow = {
  id: string
  revision: number
  hash: string
  path: string
  kind: string
  title: string
  type: string
  lifecycle: string
  from?: string
  to?: string
}
