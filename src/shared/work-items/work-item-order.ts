// Main rows lack renderer-stamped repoId; require only number and sort newest-first like GitHub Issues.
export function sortWorkItemsByNumber<T extends NamedBySearch & { number: number }>(
  items: T[]
): T[] {
  return [...items].sort((left, right) => namedFirst(left, right) || right.number - left.number)
}

type NamedBySearch = { namedBySearch?: boolean }

const namedFirst = (left: NamedBySearch, right: NamedBySearch): number =>
  Number(right.namedBySearch ?? false) - Number(left.namedBySearch ?? false)

/** The first `limit` rows; a named one comes on top of a full page, so it pushes none out. */
export function limitWorkItems<T extends NamedBySearch>(items: T[], limit: number): T[] {
  return items.slice(0, limit + items.filter((item) => item.namedBySearch).length)
}

type WorkItemOrderFields = NamedBySearch & {
  number: number
  createdAt?: string
  repoId: string
  repoHostId?: string
}

// Numbers only compare within one repo, so rows from several repos merge newest-created first;
// if any row lacks createdAt (older hosts), the whole list keeps number order.
export function sortWorkItemsByRecency<T>(
  items: readonly T[],
  fields: (item: T) => WorkItemOrderFields
): T[] {
  const keys = items.map(fields)
  const crossRepo = keys.some(
    (key) => key.repoId !== keys[0].repoId || key.repoHostId !== keys[0].repoHostId
  )
  const created = crossRepo ? keys.map((key) => Date.parse(key.createdAt ?? '')) : []
  const byCreated = crossRepo && !created.some(Number.isNaN)
  return keys
    .map((_, index) => index)
    .sort(
      (left, right) =>
        namedFirst(keys[left], keys[right]) ||
        (byCreated ? created[right] - created[left] : 0) ||
        keys[right].number - keys[left].number
    )
    .map((index) => items[index])
}
