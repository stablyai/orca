export type Obj = Record<string, unknown>
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])
export const isReservedPrototypeKey = (k: string): boolean => RESERVED.has(k)
export const isActualPlainObject = (v: unknown): v is Obj =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
export const ownValue = <T>(o: Readonly<Record<string, T>> | undefined, k: string): T | undefined =>
  o && Object.hasOwn(o, k) ? o[k] : undefined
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
export const DROP_RESERVED = Symbol('drop-reserved')
export function stripReservedDeep(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) {
    return v
  }
  if (Array.isArray(v)) {
    let out: unknown[] | null = null
    for (let i = 0; i < v.length; i += 1) {
      const c = Object.hasOwn(v, i) ? stripReservedDeep(v[i]) : DROP_RESERVED
      out = c === DROP_RESERVED || c !== v[i] ? (out ?? v.slice(0, i)) : out
      if (out && c !== DROP_RESERVED) {
        out.push(c)
      }
    }
    return out ?? v
  }
  if (!isActualPlainObject(v)) {
    return DROP_RESERVED
  }
  let out: Obj | null = null
  const entries = Object.entries(v)
  for (let i = 0; i < entries.length; i += 1) {
    const [k, val] = entries[i]
    const c = RESERVED.has(k) ? DROP_RESERVED : stripReservedDeep(val)
    out = c === DROP_RESERVED || c !== val ? (out ?? Object.fromEntries(entries.slice(0, i))) : out
    if (out && c !== DROP_RESERVED) {
      out[k] = c
    }
  }
  return out ?? v
}
export function splitKnownKeys(
  raw: unknown,
  shape: Readonly<Record<string, unknown>>,
  nested?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
) {
  if (!isActualPlainObject(raw)) {
    return null
  }
  const known: Obj = {}
  const extras: Obj = {}
  const nestedExtras: Record<string, Obj> = {}
  for (const [k, e] of Object.entries(raw)) {
    if (!RESERVED.has(k)) {
      if (Object.hasOwn(shape, k)) {
        const sub = nested && Object.hasOwn(nested, k) ? splitKnownKeys(e, nested[k]) : null
        known[k] = sub ? sub.known : e
        if (sub) {
          nestedExtras[k] = sub.extras
        }
      } else if (noReservedDeep(e)) {
        extras[k] = e
      }
    }
  }
  return { known, extras, nestedExtras }
}
const sameJson = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && denseEvery(a, (v, i) => Object.hasOwn(b, i) && sameJson(v, b[i]))
    : isActualPlainObject(a) &&
      isActualPlainObject(b) &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k])))
export const isOpaqueEcho = (v: unknown, st: Obj | undefined, k: string) =>
  v !== undefined &&
  st !== undefined &&
  Object.hasOwn(st, k) &&
  noReservedDeep(v) &&
  sameJson(v, st[k])
const allEcho = (ex: Obj, prev: Obj | undefined) =>
  Object.entries(ex).every(([k, e]) => isOpaqueEcho(e, prev, k))
export const splitMatchesStored = (
  sp: { extras: Obj; nestedExtras: Record<string, Obj> },
  prev: Obj | undefined
): boolean =>
  allEcho(sp.extras, prev) &&
  Object.entries(sp.nestedExtras).every(([nk, ne]) => {
    const pv = ownValue(prev, nk)
    return allEcho(ne, isActualPlainObject(pv) ? pv : undefined)
  })
export const indexById = (st: unknown) =>
  new Map(
    Array.isArray(st)
      ? st.flatMap((r) => (isActualPlainObject(r) && typeof r.id === 'string' ? [[r.id, r]] : []))
      : []
  )
function carryObj(next: Obj, ex: Obj, nested?: Record<string, Obj>): Obj {
  let out: Obj | undefined
  for (const [k, v] of Object.entries(ex)) {
    if (v !== undefined && !Object.hasOwn(next, k)) {
      ;(out ??= { ...next })[k] = v
    }
  }
  for (const [nk, ne] of nested ? Object.entries(nested) : []) {
    const cur = ownValue(next, nk)
    const m = isActualPlainObject(cur) ? carryObj(cur, ne) : cur
    if (m !== cur) {
      ;(out ??= { ...next })[nk] = m
    }
  }
  return out ?? next
}
export function carryRowsById(
  v: unknown,
  st: unknown,
  shape: Readonly<Obj>,
  nested?: Readonly<Record<string, Readonly<Obj>>>
): unknown {
  const byId = indexById(st)
  return Array.isArray(v) && byId.size > 0
    ? v.map((raw) => {
        const id = isActualPlainObject(raw) && typeof raw.id === 'string' ? raw.id.trim() : ''
        const sp = isActualPlainObject(raw) ? splitKnownKeys(byId.get(id), shape, nested) : null
        return isActualPlainObject(raw) && sp ? carryObj(raw, sp.extras, sp.nestedExtras) : raw
      })
    : v
}
