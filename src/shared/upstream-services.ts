export const QUIBO_REPOSITORY_URL = 'https://github.com/omarjesusperezortiz/quibo'

// Why: the release feed is stock Orca's, so installing from it would overwrite Quibo.
export function isUpstreamUpdateFeedEnabled(): boolean {
  return false
}

// Why: feedback and crash reports would send this build's data to upstream's servers.
export function isUpstreamReportUploadEnabled(): boolean {
  return false
}

// Why: star prompts and buttons would star upstream from the user's GitHub account.
export function isUpstreamStarPromptEnabled(): boolean {
  return false
}

// Why: upstream's plugin catalogs are fetched only if the user adds one by URL.
export function isUpstreamPluginCatalogSeedEnabled(): boolean {
  return false
}

// Why: the client document at orca.dev signs the user in to other apps as Orca, not Quibo.
export function isUpstreamOAuthClientDocumentEnabled(): boolean {
  return false
}
