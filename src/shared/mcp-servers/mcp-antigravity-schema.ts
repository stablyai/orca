// Normalizes MCP tool JSON schemas for Antigravity: fills missing array `items` (Gemini 400 "items: missing
// field") and drops `pattern`s / `patternProperties` keys Go's RE2 can't compile (agy rejects the toolbox).
// Pure, Hermes-safe, copy-on-write, and shared across sync CLI and cooperative-async host paths.
import { isRe2CompatiblePattern } from './re2-pattern-syntax'

const MAX_SCHEMA_DEPTH = 64
const NODES_PER_SLICE = 512
const MAX_PATTERN_LENGTH = 1 << 16
const FALLBACK_ITEMS = { type: 'string' } as const
const PRIMITIVE_ITEM_TYPES = new Set(['string', 'number', 'integer', 'boolean'])
const MAP_OF_SCHEMAS_KEYS = new Set(
  'properties patternProperties $defs definitions dependentSchemas'.split(' ')
)
const SINGLE_SCHEMA_KEYS = new Set(
  'additionalItems additionalProperties unevaluatedItems unevaluatedProperties contains propertyNames not if then else'.split(
    ' '
  )
)
const ARRAY_OF_SCHEMAS_KEYS = new Set('anyOf oneOf allOf prefixItems'.split(' '))
const CONSTRAINT_SCHEMA_KEYS = new Set(
  'type $ref $dynamicRef $recursiveRef anyOf oneOf allOf enum const properties patternProperties additionalProperties unevaluatedProperties propertyNames required minProperties maxProperties dependentRequired dependentSchemas dependencies items prefixItems additionalItems unevaluatedItems contains minItems maxItems uniqueItems minContains maxContains minimum maximum exclusiveMinimum exclusiveMaximum multipleOf minLength maxLength pattern format not if then else'.split(
    ' '
  )
)

type JsonRecord = Record<string, unknown>
type SliceBudget = { remaining: number } | null
type WalkGen<T> = Generator<undefined, T, void>

export function isPlainSchemaObject(value: unknown): value is JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isArrayType(type: unknown): boolean {
  if (typeof type === 'string') {
    return type.toLowerCase() === 'array'
  }
  return (
    Array.isArray(type) && type.some((e) => typeof e === 'string' && e.toLowerCase() === 'array')
  )
}

function hasConstraintKey(schema: JsonRecord): boolean {
  for (const key in schema) {
    if (
      Object.hasOwn(schema, key) &&
      CONSTRAINT_SCHEMA_KEYS.has(key) &&
      schema[key] !== undefined
    ) {
      return true
    }
  }
  return false
}

function fallbackItemsFromTuple(tuple: unknown): { items: JsonRecord; movedSinglePrefix: boolean } {
  if (!Array.isArray(tuple) || tuple.length === 0) {
    return { items: { ...FALLBACK_ITEMS }, movedSinglePrefix: false }
  }
  const objects = tuple.filter(isPlainSchemaObject)
  if (objects.length !== tuple.length) {
    return { items: { ...FALLBACK_ITEMS }, movedSinglePrefix: false }
  }
  if (objects.length === 1) {
    const only = objects[0]!
    return {
      items: hasConstraintKey(only) ? only : { ...only, ...FALLBACK_ITEMS },
      movedSinglePrefix: true
    }
  }
  // Preserve homogeneous primitive tuples (e.g. [number, number] coordinates).
  const firstType = typeof objects[0]!.type === 'string' ? objects[0]!.type.toLowerCase() : null
  if (
    firstType !== null &&
    PRIMITIVE_ITEM_TYPES.has(firstType) &&
    objects.every((e) => typeof e.type === 'string' && e.type.toLowerCase() === firstType)
  ) {
    return { items: { type: firstType }, movedSinglePrefix: false }
  }
  return { items: { ...FALLBACK_ITEMS }, movedSinglePrefix: false }
}

function clampMaxItems(existing: unknown, limit: number): number {
  return typeof existing === 'number' && Number.isInteger(existing) && existing >= 0
    ? Math.min(existing, limit)
    : limit
}

function* spendBudget(budget: SliceBudget, nodes: number): WalkGen<void> {
  if (budget !== null && (budget.remaining -= nodes) <= 0) {
    yield undefined
    budget.remaining = NODES_PER_SLICE
  }
}

// Bounds main-thread scan time: a pattern costs one slice node plus one per 128 chars; longer ones are dropped.
function* isRe2CompatibleGen(pattern: string, budget: SliceBudget): WalkGen<boolean> {
  yield* spendBudget(budget, 1 + Math.floor(pattern.length / 128))
  return pattern.length <= MAX_PATTERN_LENGTH && isRe2CompatiblePattern(pattern)
}

function* normalizeMapGen(
  map: JsonRecord,
  keyword: string,
  depth: number,
  ancestors: Set<object>,
  budget: SliceBudget
): WalkGen<JsonRecord> {
  let out: JsonRecord | null = null
  for (const key in map) {
    if (!Object.hasOwn(map, key)) {
      continue
    }
    // With `additionalProperties: false` this forbids keys the dropped regex allowed; still better
    // than agy refusing the whole toolbox.
    if (keyword === 'patternProperties' && !(yield* isRe2CompatibleGen(key, budget))) {
      out ??= { ...map }
      delete out[key]
      continue
    }
    const value = map[key]
    if (keyword === 'dependencies' && !isPlainSchemaObject(value)) {
      continue
    }
    const next = yield* normalizeNodeGen(value, depth + 1, ancestors, budget)
    if (next !== value) {
      out ??= { ...map }
      out[key] = next
    }
  }
  return out ?? map
}

function* normalizeListGen(
  list: readonly unknown[],
  depth: number,
  ancestors: Set<object>,
  budget: SliceBudget
): WalkGen<readonly unknown[]> {
  let out: unknown[] | null = null
  for (let i = 0; i < list.length; i += 1) {
    const next = yield* normalizeNodeGen(list[i], depth + 1, ancestors, budget)
    if (next !== list[i]) {
      out ??= [...list]
      out[i] = next
    }
  }
  return out ?? list
}

/** The walk over what a keyword holds besides `items`; null when it holds no subschemas. */
function subschemaWalk(
  key: string,
  field: unknown,
  depth: number,
  ancestors: Set<object>,
  budget: SliceBudget
): WalkGen<unknown> | null {
  if (isPlainSchemaObject(field)) {
    if (MAP_OF_SCHEMAS_KEYS.has(key) || key === 'dependencies') {
      return normalizeMapGen(field, key, depth, ancestors, budget)
    }
    return SINGLE_SCHEMA_KEYS.has(key)
      ? normalizeNodeGen(field, depth + 1, ancestors, budget)
      : null
  }
  return ARRAY_OF_SCHEMAS_KEYS.has(key) && Array.isArray(field)
    ? normalizeListGen(field, depth, ancestors, budget)
    : null
}

function itemsWalk(
  items: unknown,
  depth: number,
  ancestors: Set<object>,
  budget: SliceBudget
): WalkGen<unknown> | null {
  if (isPlainSchemaObject(items)) {
    return normalizeNodeGen(items, depth + 1, ancestors, budget)
  }
  return Array.isArray(items) ? normalizeListGen(items, depth, ancestors, budget) : null
}

function withItemType(items: unknown): unknown {
  return isPlainSchemaObject(items) && !hasConstraintKey(items)
    ? { ...items, ...FALLBACK_ITEMS }
    : items
}

function fillMissingItems(schema: JsonRecord, items: unknown): void {
  const prefix = Object.hasOwn(schema, 'prefixItems') ? schema.prefixItems : undefined
  const derived = fallbackItemsFromTuple(prefix)
  schema.items = derived.items
  if (derived.movedSinglePrefix) {
    delete schema.prefixItems
  }
  // `items: false` allows nothing after the prefix.
  if (items === false) {
    schema.maxItems = clampMaxItems(schema.maxItems, Array.isArray(prefix) ? prefix.length : 0)
  }
}

function* normalizeNodeGen(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  budget: SliceBudget
): WalkGen<unknown> {
  if (!isPlainSchemaObject(value) || depth >= MAX_SCHEMA_DEPTH || ancestors.has(value)) {
    return value
  }
  yield* spendBudget(budget, 1)
  ancestors.add(value)
  try {
    let out: JsonRecord = value
    const ensureCopy = (): JsonRecord => (out === value ? (out = { ...value }) : out)
    let arrayType = false
    let hasItems = false
    let currentItems: unknown
    for (const key in value) {
      if (!Object.hasOwn(value, key)) {
        continue
      }
      const field = value[key]
      if (key === 'type') {
        arrayType = isArrayType(field)
      } else if (key === 'items') {
        hasItems = true
        currentItems = field
      } else if (key === 'pattern' && typeof field === 'string') {
        if (!(yield* isRe2CompatibleGen(field, budget))) {
          delete ensureCopy().pattern
        }
      } else {
        const walk = subschemaWalk(key, field, depth, ancestors, budget)
        if (walk) {
          const next = yield* walk
          if (next !== field) {
            ensureCopy()[key] = next
          }
        }
      }
    }
    if (arrayType && !isPlainSchemaObject(currentItems)) {
      if (Array.isArray(currentItems)) {
        const tuple = yield* normalizeListGen(currentItems, depth, ancestors, budget)
        const copy = ensureCopy()
        copy.items = fallbackItemsFromTuple(tuple).items
        // Read from the input: it can change while the walk pauses.
        if (Object.hasOwn(value, 'additionalItems') && value.additionalItems === false) {
          copy.maxItems = clampMaxItems(copy.maxItems, currentItems.length)
        }
      } else {
        fillMissingItems(ensureCopy(), currentItems)
      }
    } else if (hasItems) {
      const walk = itemsWalk(currentItems, depth, ancestors, budget)
      const walked = walk ? yield* walk : currentItems
      const next = arrayType ? withItemType(walked) : walked
      if (next !== currentItems) {
        ensureCopy().items = next
      }
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}

function* normalizeResultGen(result: unknown, budget: SliceBudget): WalkGen<unknown> {
  if (!isPlainSchemaObject(result) || !Array.isArray(result.tools)) {
    return result
  }
  let nextTools: unknown[] | null = null
  for (let i = 0; i < result.tools.length; i += 1) {
    const tool = result.tools[i]
    if (!isPlainSchemaObject(tool) || !Object.hasOwn(tool, 'inputSchema')) {
      continue
    }
    const nextSchema = yield* normalizeNodeGen(tool.inputSchema, 0, new Set(), budget)
    if (nextSchema !== tool.inputSchema) {
      nextTools ??= [...result.tools]
      nextTools[i] = { ...tool, inputSchema: nextSchema }
    }
  }
  return nextTools ? { ...result, tools: nextTools } : result
}

const runSync = <T>(gen: WalkGen<T>): T => {
  let step = gen.next()
  while (!step.done) {
    step = gen.next()
  }
  return step.value
}

async function runAsync<T>(gen: WalkGen<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    throw signal.reason
  }
  let step = gen.next()
  while (!step.done) {
    await new Promise<void>((resolve) => {
      if (typeof setImmediate === 'function') {
        setImmediate(resolve)
      } else {
        setTimeout(resolve, 0)
      }
    })
    if (signal?.aborted) {
      gen.throw(signal.reason)
    }
    step = gen.next()
  }
  return step.value
}

export const normalizeAntigravitySchema = (schema: unknown): unknown =>
  runSync(normalizeNodeGen(schema, 0, new Set(), null))

export function normalizeMcpToolsListResult<T extends Record<string, unknown>>(result: T): T
export function normalizeMcpToolsListResult(result: unknown): unknown
export function normalizeMcpToolsListResult(result: unknown): unknown {
  return runSync(normalizeResultGen(result, null))
}

export function normalizeMcpToolsListResultAsync<T extends Record<string, unknown>>(
  result: T,
  signal?: AbortSignal
): Promise<T>
export function normalizeMcpToolsListResultAsync(
  result: unknown,
  signal?: AbortSignal
): Promise<unknown>
export function normalizeMcpToolsListResultAsync(
  result: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  return runAsync(normalizeResultGen(result, { remaining: NODES_PER_SLICE }), signal)
}
