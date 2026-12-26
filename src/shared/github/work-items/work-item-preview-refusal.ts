/** Answer to a speculative preview the host had no spare slot for; `null` means it asked GitHub. */
export const GITHUB_PREVIEW_REFUSED = 'refused' as const
export type GitHubPreviewRefused = typeof GITHUB_PREVIEW_REFUSED
