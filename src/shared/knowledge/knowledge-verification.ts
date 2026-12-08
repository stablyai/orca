import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const id = lazyZodSchema(() => z.string().min(1).max(200))
const ids = lazyZodSchema(() => z.array(id).max(100))

export const knowledgeVerificationRecordsSchema = lazyZodSchema(() =>
  z
    .array(
      z.strictObject({
        id,
        expectedRevision: z.number().int().positive().optional(),
        expectedHash: z
          .string()
          .regex(/^[a-f0-9]{16,64}$/)
          .optional(),
        owner: id.nullable().optional(),
        due_at: z.string().max(40).nullable().optional(),
        occurred_at: z.string().max(40).nullable().optional(),
        source_page: id.nullable().optional(),
        from: id.nullable().optional(),
        to: id.nullable().optional(),
        label: z.string().min(1).max(200).nullable().optional(),
        expectedEntities: ids.optional(),
        expectedDependencies: ids.optional(),
        expectedLinks: z
          .array(z.strictObject({ id, href: z.string().min(1).max(1000).optional() }))
          .max(100)
          .optional()
      })
    )
    .min(1)
    .max(100)
    .refine((records) => new Set(records.map((record) => record.id)).size === records.length, {
      message: 'Knowledge verification requires unique record IDs'
    })
)
