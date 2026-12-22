export type LocaleCatalogTree = Record<string, unknown>

function isTree(value: unknown): value is LocaleCatalogTree {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Quibo's entries over Orca's catalog. Neither input is changed. */
export function mergeLocaleOverlay(
  base: LocaleCatalogTree,
  overlay: LocaleCatalogTree
): LocaleCatalogTree {
  const merged = { ...base }
  for (const [key, value] of Object.entries(overlay)) {
    const under = Object.hasOwn(base, key) ? base[key] : undefined
    merged[key] = isTree(value) && isTree(under) ? mergeLocaleOverlay(under, value) : value
  }
  return merged
}

/** The smallest overlay that turns `base` into `merged`; entries only `base` has are kept by the merge. */
export function diffLocaleOverlay(
  base: LocaleCatalogTree,
  merged: LocaleCatalogTree
): LocaleCatalogTree {
  const overlay: LocaleCatalogTree = {}
  for (const [key, value] of Object.entries(merged)) {
    const under = Object.hasOwn(base, key) ? base[key] : undefined
    if (isTree(value) && isTree(under)) {
      const child = diffLocaleOverlay(under, value)
      if (Object.keys(child).length > 0) {
        overlay[key] = child
      }
    } else if (value !== under) {
      overlay[key] = value
    }
  }
  return overlay
}
