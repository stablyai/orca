// Runtime readers for TSP node props: the program is untrusted, so every prop is checked, never cast.
import type { TspPropBag } from './tsp-document-contract'

export type TspSpan = {
  readonly t: string
  /** Space-separated semantic tokens (`muted`, `strong`, `code`, `error`, …) or program theme names. */
  readonly s?: string
  readonly fg?: string
  readonly fx?: 'shimmer' | 'pulse' | 'none'
  readonly href?: string
}

export type TspTone =
  | 'neutral'
  | 'accent'
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'pending'
  | 'muted'
  | 'user'

const TONES: readonly TspTone[] = [
  'neutral',
  'accent',
  'info',
  'success',
  'warning',
  'error',
  'pending',
  'muted',
  'user'
]
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/

export function isTspRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readString(props: TspPropBag, key: string): string | undefined {
  const value = props[key]
  return typeof value === 'string' ? value : undefined
}

export function readNumber(props: TspPropBag, key: string): number | undefined {
  const value = props[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function readBoolean(props: TspPropBag, key: string): boolean | undefined {
  const value = props[key]
  return typeof value === 'boolean' ? value : undefined
}

export function readEnum<T extends string>(
  props: TspPropBag,
  key: string,
  allowed: readonly T[]
): T | undefined {
  const value = props[key]
  return allowed.find((candidate) => candidate === value)
}

export function readRecord(
  props: TspPropBag,
  key: string
): Readonly<Record<string, unknown>> | undefined {
  const value = props[key]
  return isTspRecord(value) ? value : undefined
}

export function readArray(props: TspPropBag, key: string): readonly unknown[] {
  const value = props[key]
  return Array.isArray(value) ? value : []
}

export function readStringArray(props: TspPropBag, key: string): readonly string[] {
  return readArray(props, key).filter((entry): entry is string => typeof entry === 'string')
}

export function readTone(props: TspPropBag, key = 'tone'): TspTone | undefined {
  return readEnum(props, key, TONES)
}

/** Program-supplied colours are applied inline, so only plain hex survives. */
export function sanitizeTspColor(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR_RE.test(value) ? value : undefined
}

function toSpan(value: unknown): TspSpan | null {
  if (typeof value === 'string') {
    return { t: value }
  }
  if (!isTspRecord(value) || typeof value.t !== 'string') {
    return null
  }
  const fx = value.fx === 'shimmer' || value.fx === 'pulse' ? value.fx : undefined
  return {
    t: value.t,
    s: typeof value.s === 'string' ? value.s : undefined,
    fg: sanitizeTspColor(value.fg),
    fx,
    href: typeof value.href === 'string' ? value.href : undefined
  }
}

/** A `TspText` value: a plain string or an array of spans. */
export function toTspSpans(value: unknown): readonly TspSpan[] {
  if (typeof value === 'string') {
    return value.length > 0 ? [{ t: value }] : []
  }
  if (!Array.isArray(value)) {
    return []
  }
  const spans: TspSpan[] = []
  for (const entry of value) {
    const span = toSpan(entry)
    if (span) {
      spans.push(span)
    }
  }
  return spans
}

export function readText(props: TspPropBag, key: string): readonly TspSpan[] {
  return toTspSpans(props[key])
}

export function spansToPlainText(spans: readonly TspSpan[]): string {
  return spans.map((span) => span.t).join('')
}
