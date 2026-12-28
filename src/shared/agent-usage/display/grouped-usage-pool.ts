import type { RateLimitBucket, RateLimitWindow } from '../rate-limits/rate-limit-types'

export type GroupedUsagePool = RateLimitBucket & { group: string }

export function isGroupedUsagePool(window: RateLimitWindow): window is GroupedUsagePool {
  return (
    'name' in window &&
    typeof window.name === 'string' &&
    'group' in window &&
    typeof window.group === 'string' &&
    window.group.length > 0
  )
}

function shortenGroup(group: string): string {
  const short = group
    .replace(/\s+models$/i, '')
    .replace(/\s+and\s+/gi, '/')
    .trim()
  return short || group
}

// Structural so mobile's passthrough buckets, whose group is unknown, fit too; `name` keeps it from being a weak type.
export type UsagePoolSibling = { name: string; group?: unknown }

export type PoolGroupLabelIndex = {
  readonly rawGroups: ReadonlySet<string>
  /** Unique raw group that shortens to each label, or null when multiple distinct groups collide. */
  readonly shortenedToRaw: ReadonlyMap<string, string | null>
}

export type PoolGroupLabelContext = readonly UsagePoolSibling[] | PoolGroupLabelIndex

function isPoolGroupLabelIndex(context: PoolGroupLabelContext): context is PoolGroupLabelIndex {
  return !Array.isArray(context)
}

/** Precompute group collision lookup in O(B) so per-bucket labeling stays O(1). */
export function createPoolGroupLabelIndex(
  buckets: readonly UsagePoolSibling[]
): PoolGroupLabelIndex {
  const rawGroups = new Set<string>()
  const shortenedToRaw = new Map<string, string | null>()
  for (const bucket of buckets) {
    if (typeof bucket.group !== 'string' || bucket.group.length === 0) {
      continue
    }
    if (rawGroups.has(bucket.group)) {
      continue
    }
    rawGroups.add(bucket.group)
    const short = shortenGroup(bucket.group)
    const existing = shortenedToRaw.get(short)
    if (existing === undefined) {
      shortenedToRaw.set(short, bucket.group)
    } else if (existing !== bucket.group) {
      shortenedToRaw.set(short, null)
    }
  }
  return { rawGroups, shortenedToRaw }
}

export function formatPoolGroupLabel(group: string, context: PoolGroupLabelContext): string {
  const short = shortenGroup(group)
  if (isPoolGroupLabelIndex(context)) {
    const shortenedOwner = context.shortenedToRaw.get(short)
    const collides =
      (short !== group && context.rawGroups.has(short)) ||
      (shortenedOwner !== undefined && shortenedOwner !== group)
    return collides ? group : short
  }
  const collides = context.some(
    (other) =>
      typeof other.group === 'string' &&
      other.group.length > 0 &&
      other.group !== group &&
      (other.group === short || shortenGroup(other.group) === short)
  )
  return collides ? group : short
}

// agy names windows "… Limit Remaining", which contradicts percentages shown as used.
export function stripPoolDirectionSuffix(windowName: string | null | undefined): string {
  return (windowName ?? '').replace(/\s*limit remaining$/i, '').trim()
}

export function formatPoolWindowName(
  pool: RateLimitBucket,
  formatMinutes: (minutes: number) => string
): string {
  // An unmapped agy window has no length; formatting 0 minutes would invent "0m".
  return pool.windowMinutes > 0
    ? formatMinutes(pool.windowMinutes)
    : stripPoolDirectionSuffix(pool.windowName)
}

export function formatPoolLabel(
  pool: GroupedUsagePool,
  context: PoolGroupLabelContext,
  formatMinutes: (minutes: number) => string
): string {
  const group = formatPoolGroupLabel(pool.group, context)
  const windowName = formatPoolWindowName(pool, formatMinutes)
  return windowName ? `${group} · ${windowName}` : group
}
