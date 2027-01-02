const EFFORT_RANK: ReadonlyMap<string, number> = new Map([
  ['none', 0],
  ['off', 0],
  ['minimal', 1],
  ['low', 2],
  ['medium', 3],
  ['high', 4],
  ['xhigh', 5],
  ['max', 6],
  ['ultra', 7]
])

/** Every effort level Orca knows by name, weakest first. */
export const KNOWN_EFFORT_LEVELS: readonly string[] = [...EFFORT_RANK.keys()]

export const effortRank = (value: string): number | undefined =>
  EFFORT_RANK.get(value.toLowerCase())

const isDefaultEffort = (value: string): boolean => value.toLowerCase() === 'default'

/** The strongest of `levels` that is no stronger than `effort`. */
export function strongestEffortLevelUpTo(
  levels: readonly string[],
  effort: string
): string | undefined {
  const ceiling = effortRank(effort) ?? -1
  return levels
    .filter((level) => (effortRank(level) ?? Infinity) <= ceiling)
    .sort((a, b) => effortRank(b)! - effortRank(a)!)[0]
}

/** Display order only: agents may report levels highest-first. Unranked entries other than
 *  `default` keep their slots; `default` is not a strength, so it is placed last. */
export function orderEffortLevels<T extends { value: string }>(choices: readonly T[]): T[] {
  const levels = choices.filter((choice) => !isDefaultEffort(choice.value))
  const ranked = levels
    .filter((choice) => effortRank(choice.value) !== undefined)
    .sort((a, b) => effortRank(a.value)! - effortRank(b.value)!)
  let next = 0
  return [
    ...levels.map((choice) => (effortRank(choice.value) === undefined ? choice : ranked[next++]!)),
    ...choices.filter((choice) => isDefaultEffort(choice.value))
  ]
}
