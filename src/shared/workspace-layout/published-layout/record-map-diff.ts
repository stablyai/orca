import type { LayoutRecordChanges } from './workspace-layout-record-types'

/** Diff two id-keyed maps into record changes; `toRecord` puts the id back on each changed value. */
export function diffRecordMaps<Value, WireRecord>(
  before: Readonly<Record<string, Value>> | undefined,
  after: Readonly<Record<string, Value>> | undefined,
  same: (left: Value, right: Value) => boolean,
  toRecord: (id: string, value: Value) => WireRecord
): LayoutRecordChanges<WireRecord> | undefined {
  if (before === after) {
    return undefined
  }
  const set = Object.entries(after ?? {}).flatMap(([id, value]) =>
    before && Object.hasOwn(before, id) && same(before[id], value) ? [] : [toRecord(id, value)]
  )
  const removed = Object.keys(before ?? {}).filter((id) => !after || !Object.hasOwn(after, id))
  return set.length || removed.length
    ? { ...(set.length ? { set } : {}), ...(removed.length ? { removed } : {}) }
    : undefined
}
