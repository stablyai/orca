import type { RepoIcon } from './repo-icon'

// Four full-size uploads fit under 1.6 MiB even at the data URL length limit.
export const MAX_CATALOG_ICONS_PER_READ = 4

/** Index into this reply, since two server registrations can have the same repo id. */
export type DeferredCatalogIcons = { deferredIcons?: { index: number; id: string }[] }
export type CatalogIconReply = { icons: Record<string, RepoIcon> }
