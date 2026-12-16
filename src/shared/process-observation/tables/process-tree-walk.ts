export function childrenByParent(
  parents: Iterable<readonly [number, number | null]>
): Map<number, number[]> {
  const children = new Map<number, number[]>()
  for (const [pid, parent] of parents) {
    if (parent !== null) {
      const siblings = children.get(parent)
      if (siblings) {
        siblings.push(pid)
      } else {
        children.set(parent, [pid])
      }
    }
  }
  return children
}

/** Every process below one, by parent links. */
export function descendants(
  children: ReadonlyMap<number, number[]>,
  root: number,
  /** Whether a listed child really is that parent's; checked only inside the tree. */
  keep: (child: number, parent: number) => boolean = () => true
): number[] {
  const found: number[] = []
  // Windows keeps a dead parent's pid, so a reused pid can close a cycle.
  const seen = new Set([root])
  const queue = [root]
  for (let index = 0; index < queue.length; index += 1) {
    const parent = queue[index]!
    for (const pid of children.get(parent) ?? []) {
      if (seen.has(pid) || !keep(pid, parent)) {
        continue
      }
      seen.add(pid)
      found.push(pid)
      queue.push(pid)
    }
  }
  return found
}
