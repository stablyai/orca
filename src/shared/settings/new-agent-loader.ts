import type { GlobalSettings } from './global-settings-types'

/** New profiles are saved with it on; unset means an existing user who never chose, who keeps the ring. */
export function newAgentLoaderEnabled(
  settings: Pick<GlobalSettings, 'experimentalNewAgentLoader'> | null | undefined
): boolean {
  return settings?.experimentalNewAgentLoader === true
}
