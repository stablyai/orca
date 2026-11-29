/**
 * Own-key counts of the Store's four lineage records (legacy, workspace-row and cross-store lineage,
 * and the uncertainty markers), so a reader can refuse an oversized record before enumerating it.
 *
 * Why: `for…in` (like `Object.keys`) over a large keyed object, which V8 keeps in dictionary mode,
 * prepares every key natively before the first iteration; a JS row budget that stops the loop cannot
 * bound that work. The Store registers each record when it takes the state, and every Store write goes
 * through `setLineageRecordKey` / `deleteLineageRecordKey`, so the count stays exact without reading
 * the record. Records nobody registered (test fixtures, ad hoc snapshots) are counted once on first
 * read and tracked from then on.
 */
const counts = new WeakMap<object, number>()

/** Counts and tracks a record the Store now owns; returns it. */
export function registerLineageRecord<T extends object>(record: T): T {
  let size = 0
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      size++
    }
  }
  counts.set(record, size)
  return record
}

/** A new, empty, tracked record. */
export function newLineageRecord<T>(): Record<string, T> {
  const record: Record<string, T> = {}
  counts.set(record, 0)
  return record
}

/** Registers the Store's lineage records after it takes or replaces its state. */
export function registerStateLineageRecords(state: {
  worktreeLineageById?: object
  workspaceLineageByChildKey?: object
  crossStoreLineageByChildKey?: object
  workspaceLineageUncertaintyByChild?: object
}): void {
  for (const record of [
    state.worktreeLineageById,
    state.workspaceLineageByChildKey,
    state.crossStoreLineageByChildKey,
    state.workspaceLineageUncertaintyByChild
  ]) {
    if (record && typeof record === 'object' && !counts.has(record)) {
      registerLineageRecord(record)
    }
  }
}

export function setLineageRecordKey<R extends object, K extends keyof R & string>(
  record: R,
  key: K,
  value: R[K]
): void {
  const size = counts.get(record)
  if (size !== undefined && !Object.hasOwn(record, key)) {
    counts.set(record, size + 1)
  }
  record[key] = value
}

/** `key` is any string: a key the record's type does not name (e.g. a corrupt saved one) is still
 *  removed and counted. */
export function deleteLineageRecordKey(
  record: Record<string, unknown> | undefined,
  key: string
): void {
  if (!record || !Object.hasOwn(record, key)) {
    return
  }
  delete record[key]
  const size = counts.get(record)
  if (size !== undefined) {
    counts.set(record, Math.max(0, size - 1))
  }
}

/** The record's own-key count, read without enumerating a tracked record. */
export function lineageRecordSize(record: Readonly<Record<string, unknown>>): number {
  const known = counts.get(record)
  if (known !== undefined) {
    return known
  }
  registerLineageRecord(record)
  return counts.get(record)!
}

/** The record's keys when it holds at most `limit`, else undefined, with nothing enumerated. */
export function boundedLineageRecordKeys(
  record: Readonly<Record<string, unknown>>,
  limit: number
): string[] | undefined {
  if (lineageRecordSize(record) > limit) {
    return undefined
  }
  const keys: string[] = []
  for (const key in record) {
    if (!Object.hasOwn(record, key)) {
      continue
    }
    if (keys.length === limit) {
      // A write that bypassed the census; remember the record is over budget.
      counts.set(record, limit + 1)
      return undefined
    }
    keys.push(key)
  }
  counts.set(record, keys.length)
  return keys
}
