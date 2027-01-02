import type { GlobalSettings } from './global-settings-types'

/** On unless switched off; an unset choice follows the default. */
export function newAgentLoaderEnabled(
  settings: Pick<GlobalSettings, 'experimentalNewAgentLoader'> | null | undefined
): boolean {
  return settings?.experimentalNewAgentLoader !== false
}

/** One store selector per mark, including when the classic ring ignores the motion preference. */
export function agentLoaderStyle(
  settings:
    | Pick<GlobalSettings, 'experimentalNewAgentLoader' | 'smoothAgentLoader'>
    | null
    | undefined
): 'ring' | 'dots' | 'smooth' {
  if (!newAgentLoaderEnabled(settings)) {
    return 'ring'
  }
  return settings?.smoothAgentLoader === true ? 'smooth' : 'dots'
}
