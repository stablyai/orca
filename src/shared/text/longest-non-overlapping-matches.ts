type MatchOptions<T> = {
  length: (match: T) => number
  overlaps: (left: T, right: T) => boolean
  compareStart: (left: T, right: T) => number
}

export function preferLongestNonOverlappingMatches<T>(
  matches: readonly T[],
  options: MatchOptions<T>
): T[] {
  // Matches that share no text can't compete, so compare only within each touching group.
  const selected: T[] = []
  let group: T[] = []
  for (const match of [...matches].sort(options.compareStart)) {
    if (group.length > 0 && !group.some((earlier) => options.overlaps(earlier, match))) {
      selected.push(...preferLongestInGroup(group, options))
      group = []
    }
    group.push(match)
  }
  selected.push(...preferLongestInGroup(group, options))
  return selected
}

function preferLongestInGroup<T>(group: readonly T[], options: MatchOptions<T>): readonly T[] {
  if (group.length < 2) {
    return group
  }
  const selected: T[] = []
  const byLengthDescending = [...group].sort(
    (a, b) => options.length(b) - options.length(a) || options.compareStart(a, b)
  )
  for (const match of byLengthDescending) {
    if (!selected.some((existing) => options.overlaps(existing, match))) {
      selected.push(match)
    }
  }
  return selected.sort(options.compareStart)
}
