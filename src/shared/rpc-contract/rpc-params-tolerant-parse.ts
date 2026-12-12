import type { ZodError, ZodType } from 'zod'

/** Advertised by hosts that drop unknown params keys but refuse any listed in the request's `crit`. */
export const RPC_PARAMS_TOLERANT_RUNTIME_CAPABILITY = 'rpc.params.tolerant.v1' as const

const REFUSED_UNKNOWN_KEY_MESSAGE = 'Unrecognized key: this object refuses keys it does not know'

/** For `z.strictObject(shape, REFUSE_UNKNOWN_KEYS)`: unknown keys stay refused, even on tolerant hosts. */
export const REFUSE_UNKNOWN_KEYS = {
  error: (issue: { code?: string }) =>
    issue.code === 'unrecognized_keys' ? REFUSED_UNKNOWN_KEY_MESSAGE : undefined
}

export type RpcParamsParse =
  | { ok: true; value: unknown }
  | { ok: false; error: ZodError }
  | { ok: false; unsupportedCritical: readonly string[] }

const JSON_POINTER = /^(?:\/(?:[^~/]|~[01])*)*$/

export function readCriticalParams(crit: unknown): readonly string[] | null {
  if (crit === undefined) {
    return []
  }
  return Array.isArray(crit) &&
    crit.every((pointer) => typeof pointer === 'string' && JSON_POINTER.test(pointer))
    ? crit
    : null
}

/** RFC 6901 JSON Pointer of a params path. */
export function paramsPointer(path: readonly PropertyKey[]): string {
  return path
    .map((segment) => `/${String(segment).replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('')
}

/** A params-free method (`schema` null) parses to undefined, so every critical key it was sent is unsupported. */
export function parseRpcParamsTolerantly(
  schema: ZodType | null,
  params: unknown,
  critical: readonly string[] = []
): RpcParamsParse {
  const parsed: RpcParamsParse =
    schema === null ? { ok: true, value: undefined } : parseDroppingUnknownKeys(schema, params)
  if (!parsed.ok) {
    return parsed
  }
  // A key the sender needs understood must survive parsing, whatever dropped it: unknown, stripped or caught.
  const unsupportedCritical = critical.filter((pointer) => {
    const segments = pointerSegments(pointer)
    return hasPath(params, segments) && !hasPath(parsed.value, segments)
  })
  return unsupportedCritical.length > 0 ? { ok: false, unsupportedCritical } : parsed
}

function parseDroppingUnknownKeys(schema: ZodType, params: unknown): RpcParamsParse {
  const first = schema.safeParse(params)
  if (first.success) {
    return { ok: true, value: first.data }
  }
  const droppable = first.error.issues.every(
    (issue) => issue.code === 'unrecognized_keys' && issue.message !== REFUSED_UNKNOWN_KEY_MESSAGE
  )
  if (!droppable) {
    return { ok: false, error: first.error }
  }
  let stripped: unknown
  try {
    stripped = structuredClone(params)
  } catch {
    return { ok: false, error: first.error }
  }
  // zod reports unknown keys at every depth in one parse, so one strip and one re-parse suffice.
  for (const issue of first.error.issues) {
    if (issue.code === 'unrecognized_keys') {
      const parent = valueAt(stripped, issue.path)
      for (const key of issue.keys) {
        if (parent !== null && typeof parent === 'object') {
          Reflect.deleteProperty(parent, key)
        }
      }
    }
  }
  const second = schema.safeParse(stripped)
  return second.success ? { ok: true, value: second.data } : { ok: false, error: second.error }
}

function pointerSegments(pointer: string): string[] {
  return pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
}

function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (node, segment) =>
      node !== null && typeof node === 'object' ? Reflect.get(node, segment) : undefined,
    root
  )
}

function hasPath(root: unknown, segments: readonly string[]): boolean {
  let node = root
  for (const segment of segments) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, segment)) {
      return false
    }
    node = Reflect.get(node, segment)
  }
  return true
}
