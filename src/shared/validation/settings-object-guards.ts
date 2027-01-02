export type Obj = Record<string, unknown>
type KnownKeys = Readonly<Record<string, unknown>>
type NestedKnownKeys = Readonly<Record<string, KnownKeys>>

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const isReservedPrototypeKey = (key: string): boolean => RESERVED_KEYS.has(key)

export const isActualPlainObject = (value: unknown): value is Obj =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const ownValue = <T>(
  object: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined => (object && Object.hasOwn(object, key) ? object[key] : undefined)

/** `Array.every`, but false for anything that is not an array or has holes. */
export function denseEvery(
  value: unknown,
  predicate: (item: unknown, index: number) => boolean
): boolean {
  if (!Array.isArray(value)) {
    return false
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !predicate(value[index], index)) {
      return false
    }
  }
  return true
}

/** Whether the value is free of reserved keys, array holes and class instances at every depth. */
export function noReservedDeep(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return true
  }
  if (Array.isArray(value)) {
    return denseEvery(value, noReservedDeep)
  }
  return (
    isActualPlainObject(value) &&
    Object.entries(value).every(([key, child]) => !RESERVED_KEYS.has(key) && noReservedDeep(child))
  )
}

/** What `stripReservedDeep` returns for a value its parent must leave out. */
export const DROP_RESERVED = Symbol('drop-reserved')

/** Removes what `noReservedDeep` refuses. */
export function stripReservedDeep(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value
  }
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null
    for (let index = 0; index < value.length; index += 1) {
      const stripped = Object.hasOwn(value, index) ? stripReservedDeep(value[index]) : DROP_RESERVED
      if (stripped === DROP_RESERVED || stripped !== value[index]) {
        copy ??= value.slice(0, index)
      }
      if (copy && stripped !== DROP_RESERVED) {
        copy.push(stripped)
      }
    }
    return copy ?? value
  }
  if (!isActualPlainObject(value)) {
    return DROP_RESERVED
  }
  let copy: Obj | null = null
  const entries = Object.entries(value)
  for (let index = 0; index < entries.length; index += 1) {
    const [key, child] = entries[index]
    const stripped = RESERVED_KEYS.has(key) ? DROP_RESERVED : stripReservedDeep(child)
    if (stripped === DROP_RESERVED || stripped !== child) {
      copy ??= Object.fromEntries(entries.slice(0, index))
    }
    if (copy && stripped !== DROP_RESERVED) {
      copy[key] = stripped
    }
  }
  return copy ?? value
}

/** Sorts an object's keys into those in `shape` and the rest, such as fields a newer version saved.
 *  Extras holding a reserved key are left out. */
export function splitKnownKeys(raw: unknown, shape: KnownKeys, nested?: NestedKnownKeys) {
  if (!isActualPlainObject(raw)) {
    return null
  }
  const known: Obj = {}
  const extras: Obj = {}
  const nestedExtras: Record<string, Obj> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (RESERVED_KEYS.has(key)) {
      continue
    }
    if (Object.hasOwn(shape, key)) {
      const nestedSplit =
        nested && Object.hasOwn(nested, key) ? splitKnownKeys(value, nested[key]) : null
      known[key] = nestedSplit ? nestedSplit.known : value
      if (nestedSplit) {
        nestedExtras[key] = nestedSplit.extras
      }
    } else if (noReservedDeep(value)) {
      extras[key] = value
    }
  }
  return { known, extras, nestedExtras }
}

function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      denseEvery(left, (item, index) => Object.hasOwn(right, index) && sameJson(item, right[index]))
    )
  }
  return (
    isActualPlainObject(left) &&
    isActualPlainObject(right) &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  )
}

/** Whether a sender only repeats the value already stored under `key`, which this version may not understand. */
export const isOpaqueEcho = (value: unknown, stored: Obj | undefined, key: string) =>
  value !== undefined &&
  stored !== undefined &&
  Object.hasOwn(stored, key) &&
  noReservedDeep(value) &&
  sameJson(value, stored[key])

const areAllOpaqueEchoes = (extras: Obj, stored: Obj | undefined) =>
  Object.entries(extras).every(([key, value]) => isOpaqueEcho(value, stored, key))

/** Whether every extra of a `splitKnownKeys` result repeats what is stored. */
export const splitMatchesStored = (
  split: { extras: Obj; nestedExtras: Record<string, Obj> },
  stored: Obj | undefined
): boolean =>
  areAllOpaqueEchoes(split.extras, stored) &&
  Object.entries(split.nestedExtras).every(([key, extras]) => {
    const storedChild = ownValue(stored, key)
    return areAllOpaqueEchoes(extras, isActualPlainObject(storedChild) ? storedChild : undefined)
  })

export const indexById = (rows: unknown) =>
  new Map(
    Array.isArray(rows)
      ? rows.flatMap((row) =>
          isActualPlainObject(row) && typeof row.id === 'string' ? [[row.id, row]] : []
        )
      : []
  )

/** Adds the extras that `next` does not set itself. */
function carryExtras(next: Obj, extras: Obj, nestedExtras?: Record<string, Obj>): Obj {
  let copy: Obj | undefined
  for (const [key, value] of Object.entries(extras)) {
    if (value !== undefined && !Object.hasOwn(next, key)) {
      copy ??= { ...next }
      copy[key] = value
    }
  }
  for (const [key, childExtras] of nestedExtras ? Object.entries(nestedExtras) : []) {
    const child = ownValue(next, key)
    const carriedChild = isActualPlainObject(child) ? carryExtras(child, childExtras) : child
    if (carriedChild !== child) {
      copy ??= { ...next }
      copy[key] = carriedChild
    }
  }
  return copy ?? next
}

/** Keeps the unknown fields of stored rows when a sender rewrites those rows without them. */
export function carryRowsById(
  rows: unknown,
  storedRows: unknown,
  shape: KnownKeys,
  nested?: NestedKnownKeys
): unknown {
  const storedById = indexById(storedRows)
  if (!Array.isArray(rows) || storedById.size === 0) {
    return rows
  }
  return rows.map((row) => {
    if (!isActualPlainObject(row)) {
      return row
    }
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    const storedSplit = splitKnownKeys(storedById.get(id), shape, nested)
    return storedSplit ? carryExtras(row, storedSplit.extras, storedSplit.nestedExtras) : row
  })
}
