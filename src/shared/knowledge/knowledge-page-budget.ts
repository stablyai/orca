import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { z } from 'zod'

const count = lazyZodSchema(() => z.number().int().nonnegative())
export const knowledgePageBudgetSchema = lazyZodSchema(() =>
  z.strictObject({
    pages: z
      .array(
        z.strictObject({
          id: z.string().nullable(),
          title: z.string().max(200),
          currentChars: count,
          attemptedChars: count,
          budgetChars: count,
          hub: z.strictObject({
            hub: z.boolean(),
            degree: count,
            percentile: z.number().min(0).max(100),
            hubPercentile: z.number().min(0).max(100),
            pages: count,
            minPages: count,
            minDegree: count
          }),
          sectionsOf: z.enum(['current', 'attempted']),
          sections: z
            .array(
              z.strictObject({
                heading: z.string().max(200),
                level: z.number().int().min(1).max(6),
                start: count,
                end: count,
                chars: count,
                subsections: count,
                candidates: z
                  .array(
                    z.strictObject({
                      id: z.string(),
                      title: z.string().max(200),
                      type: z.string().max(100),
                      linked: z.boolean(),
                      mentions: count,
                      headroomChars: z.number().int()
                    })
                  )
                  .max(3)
              })
            )
            .max(6)
        })
      )
      .max(25)
  })
)
export type KnowledgePageBudget = z.infer<typeof knowledgePageBudgetSchema>
