import type { GlobalSettings } from './global-settings-types'

/** On unless switched off; an unset choice follows the default. */
export function newAgentLoaderEnabled(
  settings: Pick<GlobalSettings, 'experimentalNewAgentLoader'> | null | undefined
): boolean {
  return settings?.experimentalNewAgentLoader !== false
}
