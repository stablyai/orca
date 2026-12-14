import type { WslDistroHoldState } from '../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { endEllipsis } from '../../text/middle-ellipsis'

export type CreateWarningTerminal = 'startup' | 'setup' | 'initial'

export type CreateWarningTerminalCause =
  | { kind: 'wsl_distro_hold'; distro: string; state: WslDistroHoldState }
  /** Counts are for agents and the CLI; UI copy never renders them. */
  | { kind: 'terminal_host_cap'; inUse?: number; limit?: number }
  | { kind: 'git_bash_console_capacity' }
  | { kind: 'pty_allocation_limit' }
  | { kind: 'terminal_process_limit' }
  | { kind: 'unknown' }

export type CreateWarningItem =
  | {
      kind: 'terminal_start_failed'
      terminal: CreateWarningTerminal
      cause: CreateWarningTerminalCause
      /** Sanitized host English; clients show it only behind disclosure, and only for `unknown`. */
      detail: string
      /** The TUI agent this startup terminal launched. */
      agent?: string
      /** The start's outcome is uncertain; never shown as a definite failure. */
      unconfirmed?: true
    }
  /** Any other create note (include-copy, upstream, setup skipped, lineage, launch fallbacks), host English. */
  | { kind: 'note'; text: string }

/** Typed parts of exactly `boundWarning`; readers use them only when `boundWarning === warning`. */
export type CreateWarningDetails = { boundWarning: string; items: CreateWarningItem[] }

export const CREATE_WARNING_MAX_ITEMS = 16
export const CREATE_WARNING_MAX_TEXT_CODE_POINTS = 1024
export const CREATE_WARNING_MAX_UTF8_BYTES = 8192
/** A distro name clients may show: no whitespace or control characters. */
// oxlint-disable-next-line eslint/no-control-regex -- control characters are exactly what it rejects; a plain range stays Hermes-safe.
export const CREATE_WARNING_DISTRO = /^[^\s\u0000-\u001f\u007f]{1,256}$/

export function codePointLength(text: string): number {
  let length = 0
  for (const _ of text) {
    length++
  }
  return length
}

// Why a code-point walk: Hermes has no TextEncoder, and both platforms must agree on the budget.
function utf8Bytes(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

/** The addon's size on the wire: its JSON, escapes and keys included, in UTF-8 bytes. */
export function createWarningDetailsBytes(details: CreateWarningDetails): number {
  return utf8Bytes(JSON.stringify(details))
}

/**
 * A received value read once into plain JSON, so a getter or `toJSON` can neither throw past the
 * caller nor answer differently to the size check and the validation. Null when it can't be
 * serialized or its JSON is over `maxBytes` in UTF-8. Never throws.
 */
export function receivedJsonSnapshot(value: unknown, maxBytes: number): { json: unknown } | null {
  try {
    const text = JSON.stringify(value)
    if (typeof text !== 'string' || utf8Bytes(text) > maxBytes) {
      return null
    }
    const json: unknown = JSON.parse(text)
    return { json }
  } catch {
    return null
  }
}

/** Text cut to the per-text budget at a grapheme, ending in "…". */
export function boundCreateWarningText(text: string): string {
  if (codePointLength(text) <= CREATE_WARNING_MAX_TEXT_CODE_POINTS) {
    return text
  }
  return (
    endEllipsis(
      text,
      (candidate) => codePointLength(candidate) <= CREATE_WARNING_MAX_TEXT_CODE_POINTS
    ) ?? ''
  )
}

/** The legacy `warning` and its typed items, built together so they never drift apart. */
export type CreateWarning = {
  readonly warning?: string
  readonly items: readonly CreateWarningItem[]
  /** False when a caller could not keep the items aligned with `warning`; details are then omitted. */
  readonly complete: boolean
}

export const NO_CREATE_WARNING: CreateWarning = Object.freeze({ items: [], complete: true })

/** Each site's existing joiner, so the legacy `warning` bytes never change. */
export type WarningJoin = (current: string | undefined, next: string) => string

export function appendCreateWarning(
  acc: CreateWarning,
  text: string,
  item: CreateWarningItem,
  join: WarningJoin
): CreateWarning {
  return { warning: join(acc.warning, text), items: [...acc.items, item], complete: acc.complete }
}

/**
 * A previously untyped sentence becomes a `note` item; `note` is a safe summary to show in its place.
 * A note over the text budget would be cut, so the pair goes incomplete and clients keep the whole text.
 */
export function appendCreateWarningNote(
  acc: CreateWarning,
  text: string,
  join: WarningJoin,
  note: string = text
): CreateWarning {
  const next = appendCreateWarning(acc, text, { kind: 'note', text: note }, join)
  return codePointLength(note) > CREATE_WARNING_MAX_TEXT_CODE_POINTS
    ? { ...next, complete: false }
    : next
}

export const joinWarningsWithSpace: WarningJoin = (current, next) =>
  current ? `${current} ${next}` : next

/** Later sentences follow "Also", lowercased, matching legacy local worktree create warnings. */
export const joinWarningsWithAlsoLowercased: WarningJoin = (current, next) =>
  current ? `${current} Also ${next[0]?.toLowerCase() ?? ''}${next.slice(1)}` : next

/** Untyped sentences as one warning, skipping absent ones. */
export function createWarningNotes(
  notes: readonly (string | undefined)[],
  join: WarningJoin = joinWarningsWithSpace
): CreateWarning {
  return notes.reduce<CreateWarning>(
    (acc, note) => (note ? appendCreateWarningNote(acc, note, join) : acc),
    NO_CREATE_WARNING
  )
}

/** A warning of one untyped sentence. */
export function createWarningNote(text: string, note: string = text): CreateWarning {
  return appendCreateWarningNote(NO_CREATE_WARNING, text, (_, next) => next, note)
}

export function combineCreateWarnings(
  a: CreateWarning,
  b: CreateWarning,
  join: WarningJoin
): CreateWarning {
  if (!a.warning) {
    return b
  }
  if (!b.warning) {
    return a
  }
  return {
    warning: join(a.warning, b.warning),
    items: [...a.items, ...b.items],
    complete: a.complete && b.complete
  }
}

/** Result fields: `warning`, plus `warningDetails` only when complete and within the shared bounds. */
export function createWarningFields(acc: CreateWarning): {
  warning?: string
  warningDetails?: CreateWarningDetails
} {
  if (!acc.warning) {
    return {}
  }
  if (!acc.complete || acc.items.length === 0 || acc.items.length > CREATE_WARNING_MAX_ITEMS) {
    return { warning: acc.warning }
  }
  const details: CreateWarningDetails = { boundWarning: acc.warning, items: [...acc.items] }
  // Over budget, the whole addon goes: clients read the legacy `warning` rather than a partial list.
  return createWarningDetailsBytes(details) > CREATE_WARNING_MAX_UTF8_BYTES
    ? { warning: acc.warning }
    : { warning: acc.warning, warningDetails: details }
}
