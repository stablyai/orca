import type { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { REFERENCE_TYPE_TEXT, schemaTypeText } from './plugin-schema-type-text'

describe('schemaTypeText', () => {
  it('parenthesizes an array of a union so [] binds to the whole union', () => {
    const union: z.core.JSONSchema.BaseSchema = {
      type: 'array',
      items: {
        anyOf: [
          { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
          { type: 'object', properties: { separator: { const: true } }, required: ['separator'] }
        ]
      }
    }
    expect(schemaTypeText(union, REFERENCE_TYPE_TEXT)).toBe(
      '({ id: string } | { separator: true })[]'
    )
  })
})
