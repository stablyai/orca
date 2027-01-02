import { isPlainRecord } from '../../validation/plain-record'

export type NativeChatMentionRecencyKind = 'chatted' | 'mentioned'

/** Recorded user-interaction timestamps for a bot/member key (`recentKey` or fallback `name`). */
type NativeChatMentionRecencyEntry = {
  readonly chattedAt?: number
  readonly mentionedAt?: number
  /** Preserves original order for legacy string-array entries that had no recorded timestamp. */
  readonly legacyOrder?: number
}

export type NativeChatMentionRecencyMap = Readonly<Record<string, NativeChatMentionRecencyEntry>>

export type NativeChatMentionRecencyReason = {
  readonly kind: NativeChatMentionRecencyKind
  readonly at: number
}

export type NativeChatMentionRecencySnapshot = {
  readonly sessionKey: string | null
  readonly recent: readonly string[]
  readonly reasons: ReadonlyMap<string, NativeChatMentionRecencyReason>
  readonly now: number
}

/** Bounded retention cap for persisted user-interaction recency entries. */
export const MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES = 64

const STORAGE_VERSION = 2
const EMPTY_REASONS: ReadonlyMap<string, NativeChatMentionRecencyReason> = new Map()

export const CLOSED_MENTION_RECENCY_SNAPSHOT: NativeChatMentionRecencySnapshot = {
  sessionKey: null,
  recent: [],
  reasons: EMPTY_REASONS,
  now: 0
}

function validTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function validLegacyOrder(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function maxTimestamp(left: number | undefined, right: number | undefined): number | undefined {
  const a = validTimestamp(left)
  const b = validTimestamp(right)
  if (a === undefined) {
    return b
  }
  if (b === undefined) {
    return a
  }
  return Math.max(a, b)
}

function minLegacyOrder(left: number | undefined, right: number | undefined): number | undefined {
  const a = validLegacyOrder(left)
  const b = validLegacyOrder(right)
  if (a === undefined) {
    return b
  }
  if (b === undefined) {
    return a
  }
  return Math.min(a, b)
}

/** Winning interaction kind and timestamp for a member; null when only legacy order is known. */
export function resolveNativeChatMentionRecency(
  entry: NativeChatMentionRecencyEntry | undefined
): NativeChatMentionRecencyReason | null {
  if (!entry) {
    return null
  }
  const chattedAt = validTimestamp(entry.chattedAt) ?? 0
  const mentionedAt = validTimestamp(entry.mentionedAt) ?? 0
  if (chattedAt <= 0 && mentionedAt <= 0) {
    return null
  }
  return chattedAt >= mentionedAt
    ? { kind: 'chatted', at: chattedAt }
    : { kind: 'mentioned', at: mentionedAt }
}

function compareRecencyEntries(
  left: readonly [string, NativeChatMentionRecencyEntry],
  right: readonly [string, NativeChatMentionRecencyEntry]
): number {
  const leftAt = resolveNativeChatMentionRecency(left[1])?.at ?? 0
  const rightAt = resolveNativeChatMentionRecency(right[1])?.at ?? 0
  if (leftAt !== rightAt) {
    return rightAt - leftAt
  }
  const leftLegacy = validLegacyOrder(left[1].legacyOrder) ?? Number.POSITIVE_INFINITY
  const rightLegacy = validLegacyOrder(right[1].legacyOrder) ?? Number.POSITIVE_INFINITY
  if (leftLegacy !== rightLegacy) {
    return leftLegacy - rightLegacy
  }
  return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0
}

function pruneNativeChatMentionRecency(
  map: NativeChatMentionRecencyMap,
  maxEntries = MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES
): NativeChatMentionRecencyMap {
  const sorted = Object.entries(map).sort(compareRecencyEntries)
  if (sorted.length <= maxEntries) {
    return Object.fromEntries(sorted)
  }
  return Object.fromEntries(sorted.slice(0, maxEntries))
}

/** Parses v2 structured records or migrates legacy `string[]` recent-mention lists without throwing. */
export function parseNativeChatMentionRecency(
  raw: unknown,
  maxEntries = MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES
): NativeChatMentionRecencyMap {
  if (Array.isArray(raw)) {
    const entries: Record<string, NativeChatMentionRecencyEntry> = {}
    let order = 0
    for (const item of raw) {
      if (typeof item === 'string' && item.length > 0 && !Object.hasOwn(entries, item)) {
        entries[item] = { legacyOrder: order }
        order += 1
      }
    }
    return pruneNativeChatMentionRecency(entries, maxEntries)
  }
  if (!isPlainRecord(raw) || raw.v !== STORAGE_VERSION || !isPlainRecord(raw.entries)) {
    return {}
  }
  const entries: Record<string, NativeChatMentionRecencyEntry> = {}
  for (const [key, value] of Object.entries(raw.entries)) {
    if (key.length === 0 || !isPlainRecord(value)) {
      continue
    }
    const chattedAt = validTimestamp(value.chattedAt)
    const mentionedAt = validTimestamp(value.mentionedAt)
    const legacyOrder =
      chattedAt === undefined && mentionedAt === undefined
        ? validLegacyOrder(value.legacyOrder)
        : undefined
    if (chattedAt === undefined && mentionedAt === undefined && legacyOrder === undefined) {
      continue
    }
    entries[key] = {
      ...(chattedAt !== undefined ? { chattedAt } : {}),
      ...(mentionedAt !== undefined ? { mentionedAt } : {}),
      ...(legacyOrder !== undefined ? { legacyOrder } : {})
    }
  }
  return pruneNativeChatMentionRecency(entries, maxEntries)
}

export function serializeNativeChatMentionRecency(map: NativeChatMentionRecencyMap): string {
  return JSON.stringify({ v: STORAGE_VERSION, entries: map })
}

/** Records a human chat or `@` mention interaction, keeping the latest timestamp per kind and bounded size. */
export function recordNativeChatMentionRecencyEntry(
  current: NativeChatMentionRecencyMap,
  key: string,
  kind: NativeChatMentionRecencyKind,
  at: number,
  maxEntries = MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES
): NativeChatMentionRecencyMap {
  if (key.length === 0 || !Number.isFinite(at) || at <= 0) {
    return current
  }
  const previous = current[key]
  const chattedAt =
    kind === 'chatted' ? Math.max(previous?.chattedAt ?? 0, at) : previous?.chattedAt
  const mentionedAt =
    kind === 'mentioned' ? Math.max(previous?.mentionedAt ?? 0, at) : previous?.mentionedAt
  const nextEntry: NativeChatMentionRecencyEntry = {
    ...(chattedAt !== undefined ? { chattedAt } : {}),
    ...(mentionedAt !== undefined ? { mentionedAt } : {})
  }
  return pruneNativeChatMentionRecency({ ...current, [key]: nextEntry }, maxEntries)
}

/** Merges persisted and unpersisted recency maps, keeping newest timestamps per kind and bounded size. */
export function mergeNativeChatMentionRecencyMaps(
  persisted: NativeChatMentionRecencyMap,
  unpersisted: NativeChatMentionRecencyMap,
  maxEntries = MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES
): NativeChatMentionRecencyMap {
  const unpersistedEntries = Object.entries(unpersisted)
  if (unpersistedEntries.length === 0) {
    return persisted
  }
  const merged: Record<string, NativeChatMentionRecencyEntry> = { ...persisted }
  for (const [key, entry] of unpersistedEntries) {
    const existing = merged[key]
    if (!existing) {
      merged[key] = entry
      continue
    }
    const chattedAt = maxTimestamp(existing.chattedAt, entry.chattedAt)
    const mentionedAt = maxTimestamp(existing.mentionedAt, entry.mentionedAt)
    if (chattedAt !== undefined || mentionedAt !== undefined) {
      merged[key] = {
        ...(chattedAt !== undefined ? { chattedAt } : {}),
        ...(mentionedAt !== undefined ? { mentionedAt } : {})
      }
      continue
    }
    const legacyOrder = minLegacyOrder(existing.legacyOrder, entry.legacyOrder)
    if (legacyOrder !== undefined) {
      merged[key] = { legacyOrder }
    }
  }
  return pruneNativeChatMentionRecency(merged, maxEntries)
}

/** Projects a recency map into ordered member keys and winning reasons for a fixed reference time. */
export function buildNativeChatMentionRecencySnapshot(
  map: NativeChatMentionRecencyMap,
  now: number,
  sessionKey: string | null = 'open'
): NativeChatMentionRecencySnapshot {
  const sorted = Object.entries(map).sort(compareRecencyEntries)
  const recent: string[] = []
  const reasons = new Map<string, NativeChatMentionRecencyReason>()
  for (const [key, entry] of sorted) {
    recent.push(key)
    const reason = resolveNativeChatMentionRecency(entry)
    if (reason) {
      reasons.set(key, reason)
    }
  }
  return { sessionKey, recent, reasons, now }
}

/** Snapshots recency and `now` on open; keeps the snapshot frozen while the same session stays open. */
export function transitionNativeChatMentionRecencySnapshot(
  current: NativeChatMentionRecencySnapshot,
  sessionKey: string | null,
  readMap: () => NativeChatMentionRecencyMap,
  now: () => number = Date.now
): NativeChatMentionRecencySnapshot {
  if (sessionKey === null) {
    return current.sessionKey === null ? current : CLOSED_MENTION_RECENCY_SNAPSHOT
  }
  if (current.sessionKey === sessionKey) {
    return current
  }
  return buildNativeChatMentionRecencySnapshot(readMap(), now(), sessionKey)
}
