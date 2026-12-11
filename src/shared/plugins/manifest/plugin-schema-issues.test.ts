import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { pluginSchemaIssueLines } from './plugin-schema-issues'

describe('pluginSchemaIssueLines', () => {
  it('keeps an emoji whole when the line cap lands inside it', () => {
    // "name: " is 6 code units, so the 199-unit cut falls between the emoji's surrogates.
    const schema = z.object({ name: z.string().refine(() => false, `${'a'.repeat(192)}😀tail`) })
    const { error } = schema.safeParse({ name: 'x' })
    expect(pluginSchemaIssueLines(error?.issues ?? [], { name: 'x' })).toEqual([
      `name: ${'a'.repeat(192)}…`
    ])
  })
})
