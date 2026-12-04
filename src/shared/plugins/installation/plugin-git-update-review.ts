import type { PluginUpdateAccessGrowth } from '../approval/plugin-update-access-growth'
import type { PluginManifest } from '../manifest/plugin-manifest'

export const PLUGIN_GIT_UPDATE_REVIEW_CHANNEL = 'plugins:gitUpdateReview'

/** Internal desktop UI request. The panel never receives the review id or grants consent. */
export type PluginGitUpdateReview = {
  reviewId: string
  installedHash: string
  installedManifest: PluginManifest
  preview: {
    pluginKey: string
    manifest: PluginManifest
    source: { kind: 'git'; url: string; ref: string }
    resolvedCommit: string
    accessGrowth: PluginUpdateAccessGrowth
    official: false
    bundled: false
  }
}
