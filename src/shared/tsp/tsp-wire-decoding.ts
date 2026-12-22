// Runtime checks for program → terminal message bodies: everything arriving on the PTY is untrusted.
import type { TspSurfaceMode } from './tsp-document-contract'
import { isTspRecord } from './tsp-prop-readers'
import type { TspClose, TspFrame, TspOpen, TspQuery } from './tsp-wire-messages'

export type TspDecoded<T> = { ok: true; value: T } | { ok: false; error: string }

const MODES: readonly TspSurfaceMode[] = ['inline', 'screen', 'flow']

function parseJsonObject(body: string): TspDecoded<Readonly<Record<string, unknown>>> {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'invalid JSON' }
  }
  return isTspRecord(value) ? { ok: true, value } : { ok: false, error: 'not a JSON object' }
}

export function isTspId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isMode(value: unknown): value is TspSurfaceMode {
  return MODES.some((mode) => mode === value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function strings(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

export function decodeTspOpen(body: string): TspDecoded<TspOpen> {
  const parsed = parseJsonObject(body)
  if (!parsed.ok) {
    return { ok: false, error: `malformed o body: ${parsed.error}` }
  }
  const { id, mode, title, role, adopt, listen } = parsed.value
  if (!isTspId(id)) {
    return { ok: false, error: 'malformed o body: missing id' }
  }
  // `inline` is the default mode; an adopting `o` ignores `mode` (only inline surfaces are adopted).
  const adopting = adopt === true
  if (!adopting && mode !== undefined && !isMode(mode)) {
    return { ok: false, error: 'malformed o body: unknown mode' }
  }
  return {
    ok: true,
    value: {
      id,
      mode: !adopting && isMode(mode) ? mode : 'inline',
      title: optionalString(title),
      role: optionalString(role),
      adopt: adopting,
      listen: listen !== false
    }
  }
}

export function decodeTspClose(body: string): TspDecoded<TspClose> {
  const parsed = parseJsonObject(body)
  if (!parsed.ok) {
    return { ok: false, error: `malformed x body: ${parsed.error}` }
  }
  const { id, keep } = parsed.value
  if (!isTspId(id)) {
    return { ok: false, error: 'malformed x body: missing id' }
  }
  return { ok: true, value: { id, keep: keep !== false } }
}

/** Null for bodies that are not a query at all (no reply, like an unknown query). */
export function decodeTspQuery(body: string): TspQuery | null {
  const parsed = parseJsonObject(body)
  if (!parsed.ok) {
    return null
  }
  const query = parsed.value
  if (query.q === 'hello') {
    return {
      q: 'hello',
      v: Array.isArray(query.v) ? query.v.filter((v): v is number => typeof v === 'number') : [],
      app: optionalString(query.app),
      ver: optionalString(query.ver),
      features: strings(query.features)
    }
  }
  if (query.q === 'blobs') {
    return { q: 'blobs', ids: strings(query.ids) }
  }
  return typeof query.q === 'string' ? { q: 'other' } : null
}

/** A failure still names `sf` when the body carried one, so the session can honour that surface's `listen`. */
export function decodeTspFrame(
  body: string
): { ok: true; value: TspFrame } | { ok: false; error: string; sf?: string } {
  const parsed = parseJsonObject(body)
  if (!parsed.ok) {
    return { ok: false, error: `malformed f body: ${parsed.error}` }
  }
  const { sf, s, ops } = parsed.value
  if (!isTspId(sf)) {
    return { ok: false, error: 'malformed f body: missing sf' }
  }
  if (typeof s !== 'number' || !Number.isFinite(s)) {
    return { ok: false, error: 'malformed f body: missing s', sf }
  }
  if (!Array.isArray(ops)) {
    return { ok: false, error: 'malformed f body: ops is not an array', sf }
  }
  return { ok: true, value: { sf, s, ops } }
}
