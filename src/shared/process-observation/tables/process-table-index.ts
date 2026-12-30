import type { ProcessTableRow } from './process-table-snapshot'

/** Share generic process-table indexes between POSIX and Windows capture shapes. */

export type ProcessTableIndexStats = {
  captures?: number
  indexBuilds: number
  rowVisits: number
  indexLookups: number
}

/** The parent/child fields every process-table row shape shares. */
export type ProcessIdentityRow = { pid: number; ppid: number }

export type ProcessTableIndexOf<Row extends ProcessIdentityRow> = {
  rows: readonly Row[]
  byPid: ReadonlyMap<number, Row>
  childrenByPpid: ReadonlyMap<number, readonly Row[]>
  stats?: ProcessTableIndexStats
}

/** POSIX process-table index shape used by foreground-process resolvers. */
export type ProcessTableIndex = ProcessTableIndexOf<ProcessTableRow>

/** Build only byPid/children indexes in one pass; unused group maps add allocations while foreground membership
 * comes directly from row pgid/root tpgid. Generic rows share this work across POSIX and Windows. */
export function buildProcessTableIndex<Row extends ProcessIdentityRow>(
  rows: readonly Row[],
  stats?: ProcessTableIndexStats
): ProcessTableIndexOf<Row> {
  if (stats) {
    stats.indexBuilds += 1
  }
  const byPid = new Map<number, Row>()
  const childrenByPpid = new Map<number, Row[]>()
  for (const row of rows) {
    if (stats) {
      stats.rowVisits += 1
    }
    // Preserve rows.find() semantics if a malformed table repeats a pid
    if (!byPid.has(row.pid)) {
      byPid.set(row.pid, row)
    }
    const children = childrenByPpid.get(row.ppid)
    if (children) {
      children.push(row)
    } else {
      childrenByPpid.set(row.ppid, [row])
    }
  }
  return { rows, byPid, childrenByPpid, stats }
}

/** Depth-first descendants copied with depth so callers cannot mutate indexed rows; retain capture child order and LIFO traversal. */
export function collectDescendantsFromIndex<Row extends ProcessIdentityRow>(
  index: ProcessTableIndexOf<Row>,
  rootPid: number,
  /** Excludes a row and everything below it. */
  prune?: (row: Row) => boolean
): (Row & { depth: number })[] {
  const descendants: (Row & { depth: number })[] = []
  // PID reuse can make a process snapshot cyclic; queue each PID at most once.
  const visited = new Set<number>([rootPid])
  const stack: { row: Row; depth: number }[] = []
  const rootChildren = index.childrenByPpid.get(rootPid)
  if (rootChildren !== undefined) {
    for (const child of rootChildren) {
      if (!visited.has(child.pid) && !prune?.(child)) {
        visited.add(child.pid)
        stack.push({ row: child, depth: 1 })
      }
    }
  }
  while (stack.length > 0) {
    const { row, depth } = stack.pop()!
    descendants.push({ ...row, depth })
    const children = index.childrenByPpid.get(row.pid)
    if (children !== undefined) {
      const nextDepth = depth + 1
      for (const child of children) {
        if (!visited.has(child.pid) && !prune?.(child)) {
          visited.add(child.pid)
          stack.push({ row: child, depth: nextDepth })
        }
      }
    }
  }
  return descendants
}

export function lookupProcessByPid<Row extends ProcessIdentityRow>(
  index: ProcessTableIndexOf<Row>,
  pid: number,
  stats = index.stats
): Row | undefined {
  if (stats) {
    stats.indexLookups += 1
  }
  return index.byPid.get(pid)
}

export function lookupProcessChildren<Row extends ProcessIdentityRow>(
  index: ProcessTableIndexOf<Row>,
  ppid: number,
  stats = index.stats
): readonly Row[] | undefined {
  if (stats) {
    stats.indexLookups += 1
  }
  return index.childrenByPpid.get(ppid)
}

// Keyed by array identity, which also pins the row shape the entry was built
// for, so the one cast below cannot hand a caller another row type's index.
const processTableIndexes = new WeakMap<readonly ProcessIdentityRow[], unknown>()

/** Weakly memoize per-snapshot identity so panes sharing a TTL capture build two indexes only once. Never share stats:
 * that would expose another caller’s counter bag and count cache hits as builds; measured callers build directly. */
export function getProcessTableIndex<Row extends ProcessIdentityRow>(
  rows: readonly Row[]
): ProcessTableIndexOf<Row> {
  const cached = processTableIndexes.get(rows) as ProcessTableIndexOf<Row> | undefined
  if (cached) {
    return cached
  }
  const index = buildProcessTableIndex(rows)
  processTableIndexes.set(rows, index)
  return index
}
