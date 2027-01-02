export type BaseEdit<T> = {
  start: number
  end: number
  replacement: T
}

type MergeEditsOps<T, Seq> = {
  baseLength: number
  isEqual: (a: T, b: T) => boolean
  emitBaseRange: (out: string[], from: number, to: number) => void
  emitReplacement: (out: string[], value: T) => void
  sliceBase: (from: number, to: number) => Seq
  applyCluster: (baseSlice: Seq, edits: BaseEdit<T>[], clusterStart: number) => string
  toText: (value: T) => string
  seqToText: (seq: Seq) => string
  resolveConflict: (baseSlice: string, oursSlice: string, theirsSlice: string) => string | null
}

function isInsertion<T>(edit: BaseEdit<T>): boolean {
  return edit.start === edit.end
}

/** Both sides insert at one place: at the edges of the text ours stays outermost, elsewhere they conflict. */
function mergeInsertions<T, Seq>(
  out: string[],
  point: number,
  ours: T,
  theirs: T,
  ops: MergeEditsOps<T, Seq>
): boolean {
  if (ops.isEqual(ours, theirs)) {
    ops.emitReplacement(out, ours)
  } else if (point === 0) {
    ops.emitReplacement(out, ours)
    ops.emitReplacement(out, theirs)
  } else if (point === ops.baseLength) {
    ops.emitReplacement(out, theirs)
    ops.emitReplacement(out, ours)
  } else {
    const resolved = ops.resolveConflict('', ops.toText(ours), ops.toText(theirs))
    if (resolved === null) {
      return false
    }
    out.push(resolved)
  }
  return true
}

/** Grows a cluster over every edit that starts inside it, as each one can reach further. */
function findCluster<T>(ours: BaseEdit<T>[], theirs: BaseEdit<T>[], oi: number, ti: number) {
  let end = Math.max(ours[oi].end, theirs[ti].end)
  let oiEnd = oi + 1
  let tiEnd = ti + 1
  let expanded = true
  while (expanded) {
    expanded = false
    while (oiEnd < ours.length && ours[oiEnd].start < end) {
      end = Math.max(end, ours[oiEnd].end)
      oiEnd += 1
      expanded = true
    }
    while (tiEnd < theirs.length && theirs[tiEnd].start < end) {
      end = Math.max(end, theirs[tiEnd].end)
      tiEnd += 1
      expanded = true
    }
  }
  return { start: Math.min(ours[oi].start, theirs[ti].start), end, oiEnd, tiEnd }
}

/** Merge two sorted non-overlapping edit lists against a shared base sequence. */
export function mergeEdits<T, Seq>(
  oursEdits: BaseEdit<T>[],
  theirsEdits: BaseEdit<T>[],
  ops: MergeEditsOps<T, Seq>
): string | null {
  const out: string[] = []
  let basePos = 0
  let oi = 0
  let ti = 0

  while (oi < oursEdits.length || ti < theirsEdits.length) {
    const o = oursEdits[oi]
    const t = theirsEdits[ti]

    if (o && t && isInsertion(o) && isInsertion(t) && o.start === t.start) {
      const point = o.start
      ops.emitBaseRange(out, basePos, point)
      if (!mergeInsertions(out, point, o.replacement, t.replacement, ops)) {
        return null
      }
      basePos = point
      oi += 1
      ti += 1
      continue
    }

    if (!t || (o && o.end <= t.start)) {
      ops.emitBaseRange(out, basePos, o.start)
      ops.emitReplacement(out, o.replacement)
      basePos = o.end
      oi += 1
      continue
    }

    if (!o || t.end <= o.start) {
      ops.emitBaseRange(out, basePos, t.start)
      ops.emitReplacement(out, t.replacement)
      basePos = t.end
      ti += 1
      continue
    }

    const cluster = findCluster(oursEdits, theirsEdits, oi, ti)
    const baseSlice = ops.sliceBase(cluster.start, cluster.end)
    const oursSlice = ops.applyCluster(baseSlice, oursEdits.slice(oi, cluster.oiEnd), cluster.start)
    const theirsSlice = ops.applyCluster(
      baseSlice,
      theirsEdits.slice(ti, cluster.tiEnd),
      cluster.start
    )
    const resolved = ops.resolveConflict(ops.seqToText(baseSlice), oursSlice, theirsSlice)
    if (resolved === null) {
      return null
    }

    ops.emitBaseRange(out, basePos, cluster.start)
    out.push(resolved)
    basePos = cluster.end
    oi = cluster.oiEnd
    ti = cluster.tiEnd
  }

  ops.emitBaseRange(out, basePos, ops.baseLength)
  return out.join('')
}
