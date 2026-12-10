import { isSameGitRepository } from './plugin-marketplace'

export type CatalogSource = { url: string; ref: string }

/** Same catalog: one repository at one ref, however its URL is spelled. */
export function isSameCatalogSource(left: CatalogSource, right: CatalogSource): boolean {
  return left.ref === right.ref && isSameGitRepository(left.url, right.url)
}

/**
 * The configured catalog an install came from: the exact URL and ref, else the only other
 * spelling of that repository at that ref (a catalog removed and added back as `.git` or SSH).
 * Two other spellings resolve to neither rather than guessing. Main, the plugin list and the
 * takeover guard share this so the list never offers an update the host refuses.
 */
export function installedCatalogSource<Catalog extends { source: CatalogSource }>(
  installed: CatalogSource,
  sources: readonly Catalog[]
): Catalog | undefined {
  const exact = sources.find(
    ({ source }) => source.url === installed.url && source.ref === installed.ref
  )
  if (exact) {
    return exact
  }
  const respelled = sources.filter(({ source }) => isSameCatalogSource(source, installed))
  return respelled.length === 1 ? respelled[0] : undefined
}
