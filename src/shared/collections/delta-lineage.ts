// Bounded per-object delta lineage: links each derived object to its predecessor's log without retaining old objects.

type LineageLog<Entry> = { nextRevision: number; entries: { revision: number; entry: Entry }[] }

export type DeltaLineage<Obj extends object, Entry> = {
  /** Record that `next` is `previous` changed by `entry`. */
  record: (previous: Obj, next: Obj, entry: Entry) => void
  /** Entries from `previous` (exclusive) to `current` (inclusive); null on fork, unknown object, or cap overflow. */
  between: (previous: Obj, current: Obj) => Entry[] | null
  logSize: (obj: Obj) => number
}

export function createDeltaLineage<Obj extends object, Entry>(
  maxChain: number
): DeltaLineage<Obj, Entry> {
  const revisions = new WeakMap<Obj, { log: LineageLog<Entry>; revision: number }>()
  return {
    record: (previous, next, entry) => {
      const prevInfo = revisions.get(previous)
      if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
        const revision = ++prevInfo.log.nextRevision
        prevInfo.log.entries.push({ revision, entry })
        if (prevInfo.log.entries.length > maxChain) {
          prevInfo.log.entries.shift()
        }
        revisions.set(next, { log: prevInfo.log, revision })
        return
      }
      const log: LineageLog<Entry> = { nextRevision: 1, entries: [{ revision: 1, entry }] }
      revisions.set(previous, { log, revision: 0 })
      revisions.set(next, { log, revision: 1 })
    },
    between: (previous, current) => {
      const prevInfo = revisions.get(previous)
      const currInfo = revisions.get(current)
      if (
        !prevInfo ||
        !currInfo ||
        prevInfo.log !== currInfo.log ||
        currInfo.revision <= prevInfo.revision
      ) {
        return null
      }
      const { entries } = currInfo.log
      if (
        entries.length === 0 ||
        currInfo.revision - prevInfo.revision > maxChain ||
        entries[0]!.revision > prevInfo.revision + 1
      ) {
        return null
      }
      const result: Entry[] = []
      for (const { revision, entry } of entries) {
        if (revision > currInfo.revision) {
          break
        }
        if (revision > prevInfo.revision) {
          result.push(entry)
        }
      }
      return result
    },
    logSize: (obj) => revisions.get(obj)?.log.entries.length ?? 0
  }
}
