const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])
export const isReservedPrototypeKey = (k: string): boolean => RESERVED.has(k)
export const isActualPlainObject = (v: unknown): v is Record<string, unknown> =>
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

export function splitKnownKeys(
  raw: unknown,
  shape: Readonly<Record<string, unknown>>,
  nested?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
) {
  if (!isActualPlainObject(raw)) {
    return null
  }
  const known: Record<string, unknown> = {}
  const extras: Record<string, unknown> = {}
  const nestedExtras: Record<string, Record<string, unknown>> = {}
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

export const isOpaqueEcho = (v: unknown, st: Record<string, unknown> | undefined, k: string) =>
  v !== undefined &&
  st !== undefined &&
  Object.hasOwn(st, k) &&
  noReservedDeep(v) &&
  sameJson(v, st[k])
const allEcho = (ex: Record<string, unknown>, prev: Record<string, unknown> | undefined) =>
  Object.entries(ex).every(([k, e]) => isOpaqueEcho(e, prev, k))
export const splitMatchesStored = (
  sp: { extras: Record<string, unknown>; nestedExtras: Record<string, Record<string, unknown>> },
  prev: Record<string, unknown> | undefined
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

const carryObj = (cur: unknown, ex: Record<string, unknown>) =>
  isActualPlainObject(cur)
    ? Object.entries(ex).reduce<Record<string, unknown> | null>(
        (o, [k, v]) => (v === undefined || Object.hasOwn(cur, k) ? o : { ...(o ?? cur), [k]: v }),
        null
      )
    : null

export function carryRowsById(
  v: unknown,
  st: unknown,
  shape: Readonly<Record<string, unknown>>,
  nested?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): unknown {
  const byId = indexById(st)
  return Array.isArray(v) && byId.size > 0
    ? v.map((raw) => {
        const id = isActualPlainObject(raw) && typeof raw.id === 'string' ? raw.id.trim() : ''
        const sp = isActualPlainObject(raw) ? splitKnownKeys(byId.get(id), shape, nested) : null
        return !sp
          ? raw
          : (Object.entries(sp.nestedExtras).reduce<Record<string, unknown> | null>(
              (out, [nk, ne]) => {
                const m = carryObj(ownValue(raw, nk), ne)
                return m ? { ...(out ?? raw), [nk]: m } : out
              },
              carryObj(raw, sp.extras)
            ) ?? raw)
      })
    : v
}
