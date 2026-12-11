import { describe, expect, it } from 'vitest'
import { normalizeAntigravitySchema, normalizeMcpToolsListResult } from './mcp-antigravity-schema'
import { normalizeMcpToolsListMessage, toolsListRequestIds } from './mcp-tools-list-jsonrpc'

describe('normalizeAntigravitySchema', () => {
  it('fills items on array parameters missing items across nested schema keywords', () => {
    const input = {
      type: 'object',
      properties: {
        order_ids: { type: 'array', description: 'Order IDs' },
        product_ids: { type: ['array', 'null'] },
        nested: {
          type: 'object',
          additionalProperties: { type: 'array' }
        },
        matrix: { type: 'array', items: { type: 'array' } },
        union: { anyOf: [{ type: 'array' }, { type: 'null' }] },
        either: { oneOf: [{ type: 'ARRAY' }] },
        merged: { allOf: [{ type: 'array' }] },
        conditional: JSON.parse(
          '{"if":{"type":"array"},"then":{"type":"array"},"else":{"not":{"type":"array"}}}'
        )
      },
      patternProperties: { '^x-': { type: 'array' } },
      $defs: { TagList: { type: 'array' } },
      definitions: { IdList: { type: 'array' } },
      dependentSchemas: { filter: { properties: { tags: { type: 'array' } } } },
      dependencies: { a: ['b'], c: { properties: { ids: { type: 'array' } } } }
    }

    const output = normalizeAntigravitySchema(input)
    expect(output).toEqual({
      type: 'object',
      properties: {
        order_ids: { type: 'array', description: 'Order IDs', items: { type: 'string' } },
        product_ids: { type: ['array', 'null'], items: { type: 'string' } },
        nested: {
          type: 'object',
          additionalProperties: { type: 'array', items: { type: 'string' } }
        },
        matrix: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
        union: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
        either: { oneOf: [{ type: 'ARRAY', items: { type: 'string' } }] },
        merged: { allOf: [{ type: 'array', items: { type: 'string' } }] },
        conditional: JSON.parse(
          '{"if":{"type":"array","items":{"type":"string"}},"then":{"type":"array","items":{"type":"string"}},"else":{"not":{"type":"array","items":{"type":"string"}}}}'
        )
      },
      patternProperties: { '^x-': { type: 'array', items: { type: 'string' } } },
      $defs: { TagList: { type: 'array', items: { type: 'string' } } },
      definitions: { IdList: { type: 'array', items: { type: 'string' } } },
      dependentSchemas: {
        filter: { properties: { tags: { type: 'array', items: { type: 'string' } } } }
      },
      dependencies: {
        a: ['b'],
        c: { properties: { ids: { type: 'array', items: { type: 'string' } } } }
      }
    })
    // Pure: never mutates the input object.
    expect('items' in input.properties.order_ids).toBe(false)
    // Idempotent: a second pass returns the exact same reference.
    expect(normalizeAntigravitySchema(output)).toBe(output)
  })

  it('normalizes empty, boolean, null, and tuple array items while preserving constraints and closed bounds', () => {
    const input = {
      type: 'object',
      properties: {
        emptyObj: { type: 'array', items: {} },
        metaOnly: { type: 'array', items: { description: 'An ID' } },
        numericConstraint: { type: 'array', items: { minimum: 5 } },
        boolTrue: { type: 'array', items: true },
        boolFalse: { type: 'array', items: false },
        nullItems: { type: 'array', items: null },
        emptyTuple: { type: 'array', items: [] },
        coordsPrefix: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }] },
        singleObjPrefix: {
          type: 'array',
          prefixItems: [{ type: 'object', properties: { ids: { type: 'array' } } }]
        },
        closedTuple: {
          type: 'array',
          prefixItems: [{ type: 'number' }, { type: 'number' }],
          items: false
        },
        closedDraft7Tuple: {
          type: 'array',
          items: [{ type: 'integer' }, { type: 'integer' }],
          additionalItems: false
        },
        uppercaseArrayTuple: {
          type: 'array',
          prefixItems: [{ type: 'ARRAY' }, { type: 'ARRAY' }]
        },
        mixedPrefix: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }] },
        draft7Tuple: { type: 'array', items: [{ type: 'integer' }, { type: 'integer' }] }
      }
    }

    const normalized = normalizeAntigravitySchema(input)
    expect(normalized).toEqual({
      type: 'object',
      properties: {
        emptyObj: { type: 'array', items: { type: 'string' } },
        metaOnly: { type: 'array', items: { description: 'An ID', type: 'string' } },
        numericConstraint: { type: 'array', items: { minimum: 5 } },
        boolTrue: { type: 'array', items: { type: 'string' } },
        boolFalse: { type: 'array', items: { type: 'string' }, maxItems: 0 },
        nullItems: { type: 'array', items: { type: 'string' } },
        emptyTuple: { type: 'array', items: { type: 'string' } },
        coordsPrefix: {
          type: 'array',
          prefixItems: [{ type: 'number' }, { type: 'number' }],
          items: { type: 'number' }
        },
        singleObjPrefix: {
          type: 'array',
          items: {
            type: 'object',
            properties: { ids: { type: 'array', items: { type: 'string' } } }
          }
        },
        closedTuple: {
          type: 'array',
          prefixItems: [{ type: 'number' }, { type: 'number' }],
          items: { type: 'number' },
          maxItems: 2
        },
        closedDraft7Tuple: {
          type: 'array',
          items: { type: 'integer' },
          additionalItems: false,
          maxItems: 2
        },
        uppercaseArrayTuple: {
          type: 'array',
          prefixItems: [
            { type: 'ARRAY', items: { type: 'string' } },
            { type: 'ARRAY', items: { type: 'string' } }
          ],
          items: { type: 'string' }
        },
        mixedPrefix: {
          type: 'array',
          prefixItems: [{ type: 'string' }, { type: 'number' }],
          items: { type: 'string' }
        },
        draft7Tuple: { type: 'array', items: { type: 'integer' } }
      }
    })
    expect(normalizeAntigravitySchema(normalized)).toBe(normalized)
  })

  it('keeps deeply nested singleton prefixItems linear in serialized size', () => {
    let nested: Record<string, unknown> = { type: 'string' }
    for (let i = 0; i < 12; i += 1) {
      nested = { type: 'array', prefixItems: [nested] }
    }
    const beforeLen = JSON.stringify(nested).length
    const afterLen = JSON.stringify(normalizeAntigravitySchema(nested)).length
    expect(afterLen).toBeLessThanOrEqual(beforeLen)
  })

  it("drops pattern and patternProperties keys Go's RE2 rejects and keeps the rest", () => {
    const input = {
      type: 'object',
      properties: {
        script_name: { allOf: [{ type: 'string' }, { pattern: '^(?!\\.\\.?$)' }] },
        quoted: { type: 'string', pattern: '^([\'"]).*\\1$' },
        pattern: { type: 'string', pattern: '^[a-z]{2,8}$' }
      },
      patternProperties: { '^(?<=x)y$': { type: 'array' }, '^x-': { type: 'string' } }
    }

    expect(normalizeAntigravitySchema(input)).toEqual({
      type: 'object',
      properties: {
        script_name: { allOf: [{ type: 'string' }, {}] },
        quoted: { type: 'string' },
        pattern: { type: 'string', pattern: '^[a-z]{2,8}$' }
      },
      patternProperties: { '^x-': { type: 'string' } }
    })
  })

  it('returns valid schemas and literal data untouched by reference', () => {
    const valid = {
      type: 'object',
      patternProperties: { '^x-[a-z]+$': { type: 'string' } },
      properties: {
        type: { type: 'string' },
        code: { type: 'string', pattern: '^(?:[A-Z]{3})?$' },
        items: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        refs: { type: 'array', items: { $ref: '#/$defs/Item' } },
        nums: { type: 'array', items: { minimum: 0 } },
        payload: {
          type: 'object',
          default: { type: 'array' },
          examples: [{ type: 'array' }],
          const: { type: 'array' },
          enum: [{ type: 'array' }]
        }
      },
      $defs: { Item: { type: 'object', properties: { id: { type: 'string' } } } }
    }

    expect(normalizeAntigravitySchema(valid)).toBe(valid)
  })

  it('handles cyclic and deeply nested schemas without throwing', () => {
    const props: Record<string, unknown> = { ids: { type: 'array' } }
    const cyclic: Record<string, unknown> = { type: 'object', properties: props }
    props.self = cyclic

    const normalized = normalizeAntigravitySchema(cyclic)
    expect(normalized).toMatchObject({
      properties: { ids: { type: 'array', items: { type: 'string' } } }
    })
    if (
      typeof normalized === 'object' &&
      normalized !== null &&
      'properties' in normalized &&
      typeof normalized.properties === 'object' &&
      normalized.properties !== null &&
      'self' in normalized.properties
    ) {
      expect(normalized.properties.self).toBe(cyclic)
    } else {
      throw new Error('expected cyclic properties')
    }

    let deep: Record<string, unknown> = { type: 'array' }
    for (let i = 0; i < 80; i += 1) {
      deep = { type: 'object', properties: { next: deep } }
    }
    expect(() => normalizeAntigravitySchema(deep)).not.toThrow()
  })
})

describe('MCP tools/list message helpers', () => {
  it('normalizes matching single and batch tools/list responses including id 0', () => {
    const ids = toolsListRequestIds([
      { jsonrpc: '2.0', id: 0, method: 'tools/list' },
      { jsonrpc: '2.0', id: 'call-1', method: 'tools/call', params: { name: 'x' } }
    ])
    expect([...ids]).toEqual([0])

    const batch = [
      {
        jsonrpc: '2.0',
        id: 0,
        result: {
          tools: [
            {
              name: 'get_orders',
              inputSchema: { type: 'object', properties: { order_ids: { type: 'array' } } }
            }
          ]
        }
      },
      {
        jsonrpc: '2.0',
        id: 'call-1',
        result: {
          tools: [{ name: 'untouched', inputSchema: { type: 'array' } }]
        }
      }
    ]

    const normalized = normalizeMcpToolsListMessage(batch, ids)
    expect(Array.isArray(normalized)).toBe(true)
    if (!Array.isArray(normalized)) {
      throw new Error('expected array batch')
    }
    expect(normalized[0]).toEqual({
      jsonrpc: '2.0',
      id: 0,
      result: {
        tools: [
          {
            name: 'get_orders',
            inputSchema: {
              type: 'object',
              properties: { order_ids: { type: 'array', items: { type: 'string' } } }
            }
          }
        ]
      }
    })
    expect(normalized[1]).toBe(batch[1])

    const alreadyValid = {
      tools: [{ name: 'ok', inputSchema: { type: 'array', items: { type: 'number' } } }]
    }
    expect(normalizeMcpToolsListResult(alreadyValid)).toBe(alreadyValid)
  })
})
