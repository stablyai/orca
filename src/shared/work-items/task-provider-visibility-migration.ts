import type { GlobalSettings } from '../settings/global-settings-types'
import type { TaskProvider } from './task-providers'

const SHOWN_ONCE_FLAGS = {
  jira: 'visibleTaskProvidersDefaultedForJira',
  itsaplan: 'visibleTaskProvidersDefaultedForItsaplan'
} as const

type ShownOnceProvider = keyof typeof SHOWN_ONCE_FLAGS

// Shows each provider once for profiles saved before it existed; a later hide sticks.
export function migrateVisibleTaskProviders(
  providers: readonly TaskProvider[],
  settings: Partial<GlobalSettings> | undefined,
  only: readonly ShownOnceProvider[] = ['jira', 'itsaplan']
): { providers: TaskProvider[]; needsSave: boolean } {
  let next = [...providers]
  let needsSave = false
  for (const provider of only) {
    if (settings?.[SHOWN_ONCE_FLAGS[provider]] === true) {
      continue
    }
    needsSave = true
    if (!next.includes(provider)) {
      next = [...next, provider]
    }
  }
  return { providers: next, needsSave }
}
