// Activity's read / clear / manual-unread marks, keyed by pane, as one host stores them, and the merge every
// device's per-key change goes through. Hosts apply changes in arrival order; values live in the host's clock.

export const ACTIVITY_MARK_FIELDS = [
  'acknowledgedAgentsByPaneKey',
  'activityClearedAtByPaneKey',
  'manuallyUnreadTurnsByPaneKey'
] as const

/** Past a window's own cap a host evicts the oldest marks (never an open pane's) down to this, not one at a time. */
export const ACTIVITY_MARK_EVICT_TO = 450

export type ActivityMarkField = (typeof ACTIVITY_MARK_FIELDS)[number]
export type ActivityMarks = Record<ActivityMarkField, Readonly<Record<string, number>>>
/** Per-key changes: a number sets the mark, null deletes it. */
export type ActivityMarkPatch = Partial<Record<ActivityMarkField, Record<string, number | null>>>

export function isActivityMarkPatchEmpty(patch: ActivityMarkPatch): boolean {
  return ACTIVITY_MARK_FIELDS.every((field) => Object.keys(patch[field] ?? {}).length === 0)
}

function usableMark(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function capActivityReadMarks(
  marks: Readonly<Record<string, number>>,
  hostNow: number
): Readonly<Record<string, number>> {
  let capped: Record<string, number> | null = null
  for (const [key, value] of Object.entries(marks)) {
    if (value > hostNow) {
      capped ??= { ...marks }
      capped[key] = hostNow
    }
  }
  return capped ?? marks
}

/**
 * Applies `patch` over `marks` and returns the marks plus only the changes that took effect.
 * - A read never moves back (max), so two devices reading in either order agree; null still deletes (unread).
 * - Read and clear stamps are capped at `hostNow`: a device whose clock runs ahead can't hide turns still to come.
 * - Clear and manual unread take the last write, so Undo can lower a clear cutoff.
 */
export function applyActivityMarkPatch(
  marks: ActivityMarks,
  patch: ActivityMarkPatch,
  hostNow: number
): { marks: ActivityMarks; applied: ActivityMarkPatch } {
  let next: ActivityMarks | null = null
  const applied: ActivityMarkPatch = {}
  for (const field of ACTIVITY_MARK_FIELDS) {
    const changes = patch[field]
    if (!changes) {
      continue
    }
    let record: Record<string, number> | null = null
    for (const [key, raw] of Object.entries(changes)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue
      }
      const previous = (record ?? marks[field])[key]
      let value: number | undefined
      if (raw === null) {
        value = undefined
      } else if (!usableMark(raw)) {
        continue
      } else if (field === 'manuallyUnreadTurnsByPaneKey') {
        value = raw
      } else {
        const capped = Math.min(raw, hostNow)
        // A stored read past the host clock (a fast device's or a whole-record write) is bounded first.
        value =
          field === 'acknowledgedAgentsByPaneKey'
            ? Math.max(Math.min(previous ?? 0, hostNow), capped)
            : capped
      }
      if (value === previous) {
        continue
      }
      record ??= { ...marks[field] }
      if (value === undefined) {
        delete record[key]
      } else {
        record[key] = value
      }
      ;(applied[field] ??= {})[key] = value ?? null
    }
    if (record) {
      next ??= { ...marks }
      next[field] = record
    }
  }
  return { marks: next ?? marks, applied }
}

/** `patch` split into parts of at most `maxKeys` keys each, for a method that bounds its batch. */
export function chunkActivityMarkPatch(
  patch: ActivityMarkPatch,
  maxKeys: number
): ActivityMarkPatch[] {
  const parts: ActivityMarkPatch[] = []
  let part: ActivityMarkPatch = {}
  let size = 0
  for (const field of ACTIVITY_MARK_FIELDS) {
    for (const [key, value] of Object.entries(patch[field] ?? {})) {
      if (size === maxKeys) {
        parts.push(part)
        part = {}
        size = 0
      }
      ;(part[field] ??= {})[key] = value
      size += 1
    }
  }
  if (size > 0) {
    parts.push(part)
  }
  return parts
}

/** The per-key changes that turn `previous` into `next`, for a writer that only holds whole records. */
export function diffActivityMarks(
  previous: Partial<ActivityMarks>,
  next: Partial<ActivityMarks>
): ActivityMarkPatch {
  const patch: ActivityMarkPatch = {}
  for (const field of ACTIVITY_MARK_FIELDS) {
    const before = previous[field] ?? {}
    const after = next[field] ?? {}
    if (before === after) {
      continue
    }
    for (const [key, value] of Object.entries(after)) {
      if (before[key] !== value) {
        ;(patch[field] ??= {})[key] = value
      }
    }
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) {
        ;(patch[field] ??= {})[key] = null
      }
    }
  }
  return patch
}
