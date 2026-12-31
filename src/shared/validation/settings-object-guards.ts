const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])
export const isReservedPrototypeKey = (k: string): boolean => RESERVED.has(k)
export const isActualPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)

export function denseEvery(v: unknown, pred: (item: unknown, i: number) => boolean): boolean {
  if (!Array.isArray(v)) {
    return false
  }
  for (let i = 0; i < v.length; i += 1) {
    if (!Object.hasOwn(v, i) || !pred(v[i], i)) {
      return false
    }
  }
  return true
}

export const noReservedDeep = (v: unknown): boolean =>
  typeof v !== 'object' || v === null
    ? true
    : Array.isArray(v)
      ? denseEvery(v, noReservedDeep)
      : isActualPlainObject(v) &&
        Object.entries(v).every(([k, e]) => !RESERVED.has(k) && noReservedDeep(e))

export function splitKnownKeys(raw: unknown, shape: Readonly<Record<string, unknown>>) {
  if (!isActualPlainObject(raw)) {
    return null
  }
  const known: Record<string, unknown> = {}
  const extras: Record<string, unknown> = {}
  for (const [k, e] of Object.entries(raw)) {
    if (!RESERVED.has(k) && (Object.hasOwn(shape, k) || noReservedDeep(e))) {
      ;(Object.hasOwn(shape, k) ? known : extras)[k] = e
    }
  }
  return { known, extras }
}

const sameJson = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && denseEvery(a, (v, i) => Object.hasOwn(b, i) && sameJson(v, b[i]))
    : isActualPlainObject(a) &&
      isActualPlainObject(b) &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k])))

export const isOpaqueEcho = (v: unknown, st: Record<string, unknown> | undefined, k: string) =>
  v !== undefined &&
  st !== undefined &&
  Object.hasOwn(st, k) &&
  noReservedDeep(v) &&
  sameJson(v, st[k])
