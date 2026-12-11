import type { GrabIntent } from './browser-grab-types'

/** A tool the toolbar Annotate button can start: the picker's two intents or screenshot markup. */
export type BrowserAnnotateStartTool = GrabIntent | 'draw'

export type BrowserAnnotateButtonStartSetting = BrowserAnnotateStartTool | 'last-used'

export const BROWSER_ANNOTATE_BUTTON_START_SETTINGS: readonly BrowserAnnotateButtonStartSetting[] =
  ['copy', 'annotate', 'draw', 'last-used']

export type BrowserAnnotateStartToolGlobalSettings = {
  /** Settings > Browser: what a click on the toolbar Annotate button starts. Grab when unset. */
  browserAnnotateButtonStartTool?: BrowserAnnotateButtonStartSetting
  /** The last tool picked from the palette or the button's menu, used by 'last-used'. */
  browserAnnotateLastUsedTool?: BrowserAnnotateStartTool
}

function isStartTool(value: unknown): value is BrowserAnnotateStartTool {
  return value === 'copy' || value === 'annotate' || value === 'draw'
}

export function getEffectiveBrowserAnnotateButtonStartSetting(
  value: unknown
): BrowserAnnotateButtonStartSetting {
  return isStartTool(value) || value === 'last-used' ? value : 'copy'
}

/** Missing or malformed persisted values fall back to Grab, the button's original behaviour. */
export function resolveBrowserAnnotateStartTool(
  settings:
    | { browserAnnotateButtonStartTool?: unknown; browserAnnotateLastUsedTool?: unknown }
    | null
    | undefined
): BrowserAnnotateStartTool {
  const setting = getEffectiveBrowserAnnotateButtonStartSetting(
    settings?.browserAnnotateButtonStartTool
  )
  if (setting !== 'last-used') {
    return setting
  }
  const lastUsed = settings?.browserAnnotateLastUsedTool
  return isStartTool(lastUsed) ? lastUsed : 'copy'
}
