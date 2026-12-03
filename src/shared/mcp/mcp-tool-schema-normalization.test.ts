import { describe, expect, it } from 'vitest'
import {
  isAntigravityMcpAgent,
  normalizeGeminiMcpSchema,
  normalizeGeminiToolsListJsonRpcMessage
} from './mcp-tool-schema-normalization'

describe('Gemini MCP tool schema normalization', () => {
  it('fills missing or untyped array items across nested containers while preserving valid schemas', () => {
    const input = {
      type: 'object',
      $defs: {
        idList: { type: 'array', description: 'IDs' },
        matrix: { type: 'array', items: { type: 'array' } }
      },
      definitions: {
        legacyTags: { type: ['array', 'null'] }
      },
      properties: {
        order_ids: { type: 'array', description: 'Order IDs' },
        product_ids: { type: 'array', items: {} },
        annotated_empty: { type: 'array', items: { description: 'Any value' } },
        items: { type: 'array' },
        coords: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }] },
        mixedTuple: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }] },
        nestedUnion: {
          oneOf: [
            { type: 'array' },
            { allOf: [{ type: 'object', additionalProperties: { type: 'array' } }] },
            { anyOf: [{ type: 'array', items: { type: 'integer' } }] }
          ]
        },
        validNumbers: { type: 'array', items: { type: 'number' } },
        validRef: { type: 'array', items: { $ref: '#/$defs/idList' } }
      }
    }

    const normalized = normalizeGeminiMcpSchema(input)
    expect(normalized).not.toBe(input)
    expect(normalized).toEqual({
      type: 'object',
      $defs: {
        idList: { type: 'array', description: 'IDs', items: { type: 'string' } },
        matrix: { type: 'array', items: { type: 'array', items: { type: 'string' } } }
      },
      definitions: {
        legacyTags: { type: ['array', 'null'], items: { type: 'string' } }
      },
      properties: {
        order_ids: { type: 'array', description: 'Order IDs', items: { type: 'string' } },
        product_ids: { type: 'array', items: { type: 'string' } },
        annotated_empty: { type: 'array', items: { description: 'Any value', type: 'string' } },
        items: { type: 'array', items: { type: 'string' } },
        coords: {
          type: 'array',
          prefixItems: [{ type: 'number' }, { type: 'number' }],
          items: { type: 'number' }
        },
        mixedTuple: {
          type: 'array',
          prefixItems: [{ type: 'string' }, { type: 'number' }],
          items: { type: 'string' }
        },
        nestedUnion: {
          oneOf: [
            { type: 'array', items: { type: 'string' } },
            {
              allOf: [
                {
                  type: 'object',
                  additionalProperties: { type: 'array', items: { type: 'string' } }
                }
              ]
            },
            { anyOf: [{ type: 'array', items: { type: 'integer' } }] }
          ]
        },
        validNumbers: { type: 'array', items: { type: 'number' } },
        validRef: { type: 'array', items: { $ref: '#/$defs/idList' } }
      }
    })
    // Untouched subtrees keep their exact object identity.
    const props =
      typeof normalized === 'object' &&
      normalized !== null &&
      'properties' in normalized &&
      typeof normalized.properties === 'object' &&
      normalized.properties !== null
        ? normalized.properties
        : null
    expect(props && 'validNumbers' in props ? props.validNumbers : null).toBe(
      input.properties.validNumbers
    )
    expect(props && 'validRef' in props ? props.validRef : null).toBe(input.properties.validRef)
    // Idempotent on already-normalized schemas.
    expect(normalizeGeminiMcpSchema(normalized)).toBe(normalized)
  })

  it('preserves closed tuples, allOf/anyOf/ref-supplied items, normalizes non-item refs, and keeps nested tuples linear', () => {
    const preserved = {
      type: 'object',
      $defs: { intItems: { items: { type: 'integer' } } },
      properties: {
        closedTuple: { type: 'array', prefixItems: [{ type: 'string' }], items: false },
        splitAllOf: { allOf: [{ type: 'array' }, { items: { type: 'integer' } }] },
        parentAllOf: { type: 'array', allOf: [{ items: { type: 'integer' } }] },
        parentItemsChildAllOf: { items: { type: 'integer' }, allOf: [{ type: 'array' }] },
        typedAnyOf: {
          type: 'array',
          anyOf: [{ items: { type: 'integer' } }, { items: { type: 'boolean' } }]
        },
        refItems: { type: 'array', $ref: '#/$defs/intItems' }
      }
    }
    expect(normalizeGeminiMcpSchema(preserved)).toBe(preserved)

    // A local $ref whose target does not supply `items` still gets the fallback.
    expect(
      normalizeGeminiMcpSchema({
        type: 'object',
        $defs: { nonEmpty: { minItems: 1 } },
        properties: { ids: { type: 'array', $ref: '#/$defs/nonEmpty' } }
      })
    ).toEqual({
      type: 'object',
      $defs: { nonEmpty: { minItems: 1 } },
      properties: {
        ids: { type: 'array', $ref: '#/$defs/nonEmpty', items: { type: 'string' } }
      }
    })

    // `items: true` (any value) still gets a concrete Gemini fallback.
    expect(normalizeGeminiMcpSchema({ type: 'array', items: true })).toEqual({
      type: 'array',
      items: { type: 'string' }
    })

    // 8 levels of nested single-element tuples must stay linear, not 2^8 exponential.
    let nested: Record<string, unknown> = { type: 'string' }
    for (let depth = 0; depth < 8; depth += 1) {
      nested = { type: 'array', prefixItems: [nested] }
    }
    const normalizedNested = normalizeGeminiMcpSchema(nested)
    expect(JSON.stringify(normalizedNested).length).toBeLessThan(800)

    // Empty tools lists and JSON-RPC error replies still mark matching request IDs as completed.
    const matched: (string | number)[] = []
    normalizeGeminiToolsListJsonRpcMessage(
      [
        { jsonrpc: '2.0', id: 10, result: { tools: [] } },
        { jsonrpc: '2.0', id: 11, error: { code: -32000, message: 'failed' } }
      ],
      new Set([10, 11]),
      (id) => matched.push(id)
    )
    expect(matched).toEqual([10, 11])
  })

  it('normalizes only matching tools/list responses in JSON-RPC single and batch payloads', () => {
    const batch = [
      {
        jsonrpc: '2.0',
        id: 1,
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
        id: 2,
        result: {
          tools: [
            {
              name: 'non_list_call_data',
              inputSchema: { type: 'object', properties: { raw: { type: 'array' } } }
            }
          ]
        }
      }
    ]
    const out = normalizeGeminiToolsListJsonRpcMessage(batch, new Set([1]))
    expect(out.changed).toBe(true)
    expect(out.message).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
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
      },
      batch[1]
    ])
    expect(Array.isArray(out.message) ? out.message[1] : null).toBe(batch[1])
  })

  it('scopes normalization to antigravity only', () => {
    expect(isAntigravityMcpAgent('antigravity')).toBe(true)
    expect(isAntigravityMcpAgent('claude')).toBe(false)
    expect(isAntigravityMcpAgent('codex')).toBe(false)
    expect(isAntigravityMcpAgent('opencode2')).toBe(false)
  })
})
