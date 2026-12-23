/** The resource lists' sort: heaviest first by memory or CPU, or by name. */
export type ResourceSortOption = 'memory' | 'cpu' | 'name'

/** A sampled value; null when the row was not measured. */
type ResourceMetric = number | null

export type ResourceSortKey = {
  cpu: ResourceMetric
  memory: ResourceMetric
  name: string
  id: string
}

function compareMetricDesc(a: ResourceMetric, b: ResourceMetric): number {
  // Keep unsampled rows after measured consumers in descending metric sorts.
  if (a === null && b === null) {
    return 0
  }
  if (a === null) {
    return 1
  }
  if (b === null) {
    return -1
  }
  return b - a
}

// Locale order can call distinct ids equal; code units never do.
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** A sorted copy of `list`; ties keep a fixed order, whichever source a row came from. */
export function sortResourceRows<T>(
  list: readonly T[],
  sort: ResourceSortOption,
  row: (item: T) => ResourceSortKey
): T[] {
  // Read each key once: a chat's name is a scan of the agent catalog.
  return list
    .map((item) => ({ item, key: row(item) }))
    .sort(({ key: a }, { key: b }) => {
      const byOption =
        sort === 'memory'
          ? compareMetricDesc(a.memory, b.memory)
          : sort === 'cpu'
            ? compareMetricDesc(a.cpu, b.cpu)
            : a.name.localeCompare(b.name)
      return byOption || compareCodeUnits(a.id, b.id)
    })
    .map(({ item }) => item)
}
