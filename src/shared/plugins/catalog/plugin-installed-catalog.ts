import { isSameGitRepository } from './plugin-marketplace'

export type CatalogSource = { url: string; ref: string }

/** `refs/heads/main` reads as `main`; a tag ref keeps its namespace, since a branch may share its name. */
function branchName(ref: string): string {
  return ref.replace(/^refs\/heads\//, '')
}

/** Same catalog: one repository at one ref, however its URL or branch is spelled. */
export function isSameCatalogSource(left: CatalogSource, right: CatalogSource): boolean {
  return branchName(left.ref) === branchName(right.ref) && isSameGitRepository(left.url, right.url)
}

function exactCatalogSource<Catalog extends { source: CatalogSource }>(
  wanted: CatalogSource,
  sources: readonly Catalog[]
): Catalog | undefined {
  return sources.find(({ source }) => source.url === wanted.url && source.ref === wanted.ref)
}

/** The saved catalog that adding `added` would repeat: the exact URL and ref, else another spelling. */
export function repeatedCatalogSource<Catalog extends { source: CatalogSource }>(
  added: CatalogSource,
  sources: readonly Catalog[]
): Catalog | undefined {
  return (
    exactCatalogSource(added, sources) ??
    sources.find(({ source }) => isSameCatalogSource(source, added))
  )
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
  const exact = exactCatalogSource(installed, sources)
  if (exact) {
    return exact
  }
  const respelled = sources.filter(({ source }) => isSameCatalogSource(source, installed))
  return respelled.length === 1 ? respelled[0] : undefined
}
