import type { Worktree } from '../../worktree/types'

const MAX_PACKED_RANK = 0xffff

/** Stable sort by frozen rank; unranked rows go last. Packs small ranks for a fast typed-array sort. */
export function sortWorktreesByRank(
  worktrees: Worktree[],
  rankOf: (worktree: Worktree) => number | undefined
): Worktree[] {
  const count = worktrees.length
  if (count <= 1) {
    return worktrees
  }
  if (count <= MAX_PACKED_RANK) {
    const packed = new Uint32Array(count)
    let alreadySorted = true
    let allPackable = true
    let previousRank = -1
    for (let i = 0; i < count; i += 1) {
      const raw = rankOf(worktrees[i])
      let packedRank: number
      if (raw === undefined) {
        packedRank = MAX_PACKED_RANK
      } else if (Number.isInteger(raw) && raw >= 0 && raw < MAX_PACKED_RANK) {
        packedRank = raw
      } else {
        allPackable = false
        break
      }
      packed[i] = ((packedRank << 16) | i) >>> 0
      if (packedRank < previousRank) {
        alreadySorted = false
      }
      previousRank = packedRank
    }
    if (allPackable) {
      if (alreadySorted) {
        return worktrees
      }
      packed.sort()
      const sorted: Worktree[] = []
      for (let i = 0; i < count; i += 1) {
        sorted.push(worktrees[packed[i] & 0xffff])
      }
      return sorted
    }
  }
  const ranks = new Float64Array(count)
  let alreadySorted = true
  let previousRank = -Infinity
  for (let i = 0; i < count; i += 1) {
    const rank = rankOf(worktrees[i]) ?? Infinity
    ranks[i] = rank
    if (rank < previousRank) {
      alreadySorted = false
    }
    previousRank = rank
  }
  if (alreadySorted) {
    return worktrees
  }
  const order: number[] = []
  for (let i = 0; i < count; i += 1) {
    order.push(i)
  }
  order.sort((a, b) => ranks[a] - ranks[b])
  const sorted: Worktree[] = []
  for (let i = 0; i < count; i += 1) {
    sorted.push(worktrees[order[i]])
  }
  return sorted
}
