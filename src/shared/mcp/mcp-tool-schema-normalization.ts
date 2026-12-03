// Normalizes MCP tool JSON schemas for Gemini/Antigravity, which rejects `type: "array"` nodes
// that omit `items` (or leave `items` untyped) with HTTP 400 INVALID_ARGUMENT.
import { normalizeMcpAgentId } from '../mcp-servers/mcp-servers'

const MAX_SCHEMA_DEPTH = 64
const FALLBACK_ARRAY_ITEMS = Object.freeze({ type: 'string' } as const)
const PRIMITIVE_SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean'])
const SUBSCHEMA_MAP_KEYS = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas'
] as const
const SUBSCHEMA_SINGLE_KEYS = [
  'additionalProperties',
  'additionalItems',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'propertyNames'
] as const
const SCHEMA_CONSTRAINT_KEYS = [
  'type',
  '$ref',
  'anyOf',
  'oneOf',
  'allOf',
  'enum',
  'const',
  'properties',
  'items',
  'prefixItems'
] as const

type JsonObject = Record<string, unknown>
const isPlainObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Agents backed by Gemini's strict function-declaration schema validator. */
export const isAntigravityMcpAgent = (agent: string): boolean =>
  normalizeMcpAgentId(agent) === 'antigravity'

function declaresArrayType(schema: JsonObject): boolean {
  const { type } = schema
  if (typeof type === 'string') {
    return type.toLowerCase() === 'array'
  }
  return (
    Array.isArray(type) &&
    type.some((entry) => typeof entry === 'string' && entry.toLowerCase() === 'array')
  )
}

const hasSchemaConstraint = (schema: JsonObject): boolean =>
  SCHEMA_CONSTRAINT_KEYS.some((key) => schema[key] !== undefined)

function definesItemsSchema(node: unknown): boolean {
  if (!isPlainObject(node)) {
    return false
  }
  const { items } = node
  return (
    items === false ||
    (isPlainObject(items) ? hasSchemaConstraint(items) : Array.isArray(items) && items.length > 0)
  )
}

function resolveLocalRef(ref: string, root: JsonObject): JsonObject | null {
  if (!ref.startsWith('#/')) {
    return null
  }
  let current: unknown = root
  for (const segment of ref.slice(2).split('/')) {
    if (!isPlainObject(current)) {
      return null
    }
    current = current[segment.replace(/~1/g, '/').replace(/~0/g, '~')]
  }
  return isPlainObject(current) ? current : null
}

function nodeSuppliesItems(node: unknown, root: JsonObject, depth: number): boolean {
  if (depth >= MAX_SCHEMA_DEPTH || !isPlainObject(node)) {
    return false
  }
  if (definesItemsSchema(node)) {
    return true
  }
  if (typeof node.$ref === 'string') {
    const target = node.$ref.startsWith('#/') ? resolveLocalRef(node.$ref, root) : null
    return (
      !node.$ref.startsWith('#/') || (target !== null && nodeSuppliesItems(target, root, depth + 1))
    )
  }
  const has = (entry: unknown): boolean => nodeSuppliesItems(entry, root, depth + 1)
  return (
    (Array.isArray(node.allOf) && node.allOf.some(has)) ||
    (Array.isArray(node.anyOf) && node.anyOf.length > 0 && node.anyOf.every(has)) ||
    (Array.isArray(node.oneOf) && node.oneOf.length > 0 && node.oneOf.every(has))
  )
}

/** Flat O(1) fallback so nested tuples never duplicate subtrees exponentially. */
function fallbackItemsFromPrefixItems(prefixItems: unknown): JsonObject {
  if (
    !Array.isArray(prefixItems) ||
    prefixItems.length === 0 ||
    !prefixItems.every(isPlainObject)
  ) {
    return { ...FALLBACK_ARRAY_ITEMS }
  }
  const firstType = prefixItems[0]?.type
  return typeof firstType === 'string' &&
    PRIMITIVE_SCALAR_TYPES.has(firstType.toLowerCase()) &&
    prefixItems.every((entry) => entry.type === firstType)
    ? { type: firstType }
    : { ...FALLBACK_ARRAY_ITEMS }
}

function normalizeSubschemaMap(map: JsonObject, root: JsonObject, depth: number): JsonObject {
  let next: JsonObject | null = null
  for (const [key, value] of Object.entries(map)) {
    const normalized = normalizeSchemaNode(value, root, depth + 1, false)
    if (normalized !== value) {
      next ??= { ...map }
      next[key] = normalized
    }
  }
  return next ?? map
}

function normalizeSubschemaList(
  list: readonly unknown[],
  root: JsonObject,
  depth: number,
  inheritedItems: boolean
): readonly unknown[] {
  let next: unknown[] | null = null
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i]
    const normalized = normalizeSchemaNode(entry, root, depth + 1, inheritedItems)
    if (normalized !== entry) {
      next ??= [...list]
      next[i] = normalized
    }
  }
  return next ?? list
}

function withProp(
  base: JsonObject,
  current: JsonObject | undefined,
  key: string,
  value: unknown
): JsonObject {
  const target = current ?? { ...base }
  target[key] = value
  return target
}

function normalizeSchemaNode(
  node: unknown,
  root: JsonObject,
  depth: number,
  inheritedItems: boolean
): unknown {
  if (depth >= MAX_SCHEMA_DEPTH || !isPlainObject(node)) {
    return node
  }
  let next: JsonObject | undefined
  for (const key of SUBSCHEMA_MAP_KEYS) {
    const value = node[key]
    if (isPlainObject(value)) {
      const normalized = normalizeSubschemaMap(value, root, depth)
      if (normalized !== value) {
        next = withProp(node, next, key, normalized)
      }
    }
  }
  for (const key of SUBSCHEMA_SINGLE_KEYS) {
    const value = node[key]
    if (isPlainObject(value)) {
      const normalized = normalizeSchemaNode(value, root, depth + 1, false)
      if (normalized !== value) {
        next = withProp(node, next, key, normalized)
      }
    }
  }
  const ownSuppliesItems = inheritedItems || definesItemsSchema(node)
  for (const [key, passItems] of [
    ['prefixItems', false],
    ['anyOf', ownSuppliesItems],
    ['oneOf', ownSuppliesItems]
  ] as const) {
    const value = node[key]
    if (Array.isArray(value)) {
      const normalized = normalizeSubschemaList(value, root, depth, passItems)
      if (normalized !== value) {
        next = withProp(node, next, key, normalized)
      }
    }
  }
  if (Array.isArray(node.allOf)) {
    const allOfItems =
      ownSuppliesItems || node.allOf.some((entry) => nodeSuppliesItems(entry, root, depth + 1))
    const normalized = normalizeSubschemaList(node.allOf, root, depth, allOfItems)
    if (normalized !== node.allOf) {
      next = withProp(node, next, 'allOf', normalized)
    }
  }
  const rawItems = node.items
  let normalizedItems = rawItems
  if (isPlainObject(rawItems)) {
    normalizedItems = normalizeSchemaNode(rawItems, root, depth + 1, false)
  } else if (Array.isArray(rawItems)) {
    normalizedItems = normalizeSubschemaList(rawItems, root, depth, false)
  }
  if (normalizedItems !== rawItems) {
    next = withProp(node, next, 'items', normalizedItems)
  }
  const delegatedItems = inheritedItems || nodeSuppliesItems(node, root, depth)
  if (declaresArrayType(node) && !delegatedItems) {
    const prefixItems = next ? next.prefixItems : node.prefixItems
    if (
      normalizedItems === undefined ||
      normalizedItems === null ||
      normalizedItems === true ||
      (Array.isArray(normalizedItems) && normalizedItems.length === 0)
    ) {
      next = withProp(node, next, 'items', fallbackItemsFromPrefixItems(prefixItems))
    } else if (isPlainObject(normalizedItems) && !hasSchemaConstraint(normalizedItems)) {
      next = withProp(node, next, 'items', { ...normalizedItems, type: 'string' })
    }
  }
  return next ?? node
}

/** Ensures every array schema node carries a Gemini-valid `items` schema, preserving untouched subtrees. */
export function normalizeGeminiMcpSchema(schema: unknown): unknown {
  return isPlainObject(schema) ? normalizeSchemaNode(schema, schema, 0, false) : schema
}

/** Normalizes every tool's `inputSchema` in an MCP `tools/list` result object. */
export function normalizeGeminiToolsListResult(result: JsonObject): {
  result: JsonObject
  changed: boolean
}
export function normalizeGeminiToolsListResult(result: unknown): {
  result: unknown
  changed: boolean
}
export function normalizeGeminiToolsListResult(result: unknown): {
  result: unknown
  changed: boolean
} {
  if (!isPlainObject(result) || !Array.isArray(result.tools)) {
    return { result, changed: false }
  }
  let nextTools: unknown[] | null = null
  for (let i = 0; i < result.tools.length; i += 1) {
    const tool = result.tools[i]
    if (!isPlainObject(tool) || !isPlainObject(tool.inputSchema)) {
      continue
    }
    const normalized = normalizeGeminiMcpSchema(tool.inputSchema)
    if (normalized !== tool.inputSchema) {
      nextTools ??= [...result.tools]
      nextTools[i] = { ...tool, inputSchema: normalized }
    }
  }
  return nextTools
    ? { result: { ...result, tools: nextTools }, changed: true }
    : { result, changed: false }
}

function normalizeSingleJsonRpcResponse(
  message: unknown,
  matchingIds?: ReadonlySet<string | number>,
  onMatchedId?: (id: string | number) => void
): { message: unknown; changed: boolean } {
  if (
    !isPlainObject(message) ||
    'method' in message ||
    (!('result' in message) && !('error' in message))
  ) {
    return { message, changed: false }
  }
  if (matchingIds !== undefined) {
    const { id } = message
    if ((typeof id !== 'string' && typeof id !== 'number') || !matchingIds.has(id)) {
      return { message, changed: false }
    }
    onMatchedId?.(id)
  }
  if ('error' in message || !('result' in message)) {
    return { message, changed: false }
  }
  const { result, changed } = normalizeGeminiToolsListResult(message.result)
  return changed ? { message: { ...message, result }, changed: true } : { message, changed: false }
}

/** Normalizes a JSON-RPC `tools/list` response (single or batch) when its id matches `matchingIds`. */
export function normalizeGeminiToolsListJsonRpcMessage(
  message: unknown,
  matchingIds?: ReadonlySet<string | number>,
  onMatchedId?: (id: string | number) => void
): { message: unknown; changed: boolean } {
  if (Array.isArray(message)) {
    let next: unknown[] | null = null
    for (let i = 0; i < message.length; i += 1) {
      const item = message[i]
      const normalized = normalizeSingleJsonRpcResponse(item, matchingIds, onMatchedId)
      if (normalized.changed) {
        next ??= [...message]
        next[i] = normalized.message
      }
    }
    return next ? { message: next, changed: true } : { message, changed: false }
  }
  return normalizeSingleJsonRpcResponse(message, matchingIds, onMatchedId)
}
