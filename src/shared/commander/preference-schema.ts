import * as z from 'zod'

// These factories are also loaded directly by the plain-Node MCP server.
export function createCommanderMemoryIdSchema() {
  return z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
}

export function createCommanderPreferenceResultSchema(pageId: z.ZodString) {
  return z.discriminatedUnion('matched', [
    z.object({
      matched: z.literal(true),
      answer: z.string().min(1).max(2000),
      rulePageId: pageId,
      ruleVersion: z.number().int().positive(),
      decisionPageId: pageId
    }),
    z.object({ matched: z.literal(false), reason: z.enum(['missing', 'conflict', 'disabled']) })
  ])
}
