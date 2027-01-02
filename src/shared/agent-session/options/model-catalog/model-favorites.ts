/**
 * Model favorites: an ordered list of model ids, starred from a model picker and stored in
 * GlobalSettings so every picker and every window reads the same list.
 */

/** Starred ids keep their first-star order; re-starring moves a model to the end. */
export function toggleFavoriteModel(favoriteIds: readonly string[], modelId: string): string[] {
  return favoriteIds.includes(modelId)
    ? favoriteIds.filter((id) => id !== modelId)
    : [...favoriteIds, modelId]
}

/**
 * Starred rows first in their starred order, then the rest in catalog order. Rows missing from
 * `models` are skipped, so a favorite whose model left the catalog costs a stale id, not a row.
 */
export function favoritesFirst<T extends { value: string }>(
  models: readonly T[],
  favoriteIds: readonly string[]
): T[] {
  const byId = new Map(models.map((model) => [model.value, model]))
  const starred = favoriteIds.flatMap((id) => {
    const model = byId.get(id)
    return model ? [model] : []
  })
  const starredIds = new Set(starred.map((model) => model.value))
  return [...starred, ...models.filter((model) => !starredIds.has(model.value))]
}

/** The starred rows alone, in starred order, for the pinned Favorites group. */
export function favoriteRows<T extends { value: string }>(
  models: readonly T[],
  favoriteIds: readonly string[]
): T[] {
  const byId = new Map(models.map((model) => [model.value, model]))
  return favoriteIds.flatMap((id) => {
    const model = byId.get(id)
    return model ? [model] : []
  })
}

/** Drag reorder inside the Favorites group: moves a starred id to `toIndex`. */
export function moveFavoriteModel(
  favoriteIds: readonly string[],
  modelId: string,
  toIndex: number
): string[] {
  const rest = favoriteIds.filter((id) => id !== modelId)
  if (rest.length === favoriteIds.length) {
    return [...favoriteIds]
  }
  rest.splice(Math.max(0, Math.min(toIndex, rest.length)), 0, modelId)
  return rest
}
