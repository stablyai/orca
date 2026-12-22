import {
  pluginExecutionProfile,
  type PluginExecutionProfile
} from '../contributions/plugin-execution-profile'
import { pluginPanelWarningLabel } from './plugin-panel-icon-fallback'

type MobilePanel = { title: string; ui?: 'html' | 'components'; mobile?: boolean }

/**
 * Why a worker: a phone's frame still resolves `dns-prefetch` and `preconnect` host names (seen on
 * Android System WebView 113), so only a plugin whose worker already reaches the network shows there.
 */
export function pluginExecutionShowsOnMobile(
  execution: PluginExecutionProfile | undefined
): boolean {
  return execution === 'trusted-worker'
}

/** Every way a phone opens a frame passes this: an html panel that set `mobile`, of a plugin with a worker. */
export function phoneOpensPanel(
  manifest: Parameters<typeof pluginExecutionProfile>[0],
  panel: { ui?: string; mobile?: boolean }
): boolean {
  return (
    panel.ui !== 'components' &&
    panel.mobile === true &&
    pluginExecutionShowsOnMobile(pluginExecutionProfile(manifest))
  )
}

/** Accepted rather than refused for the same reason as `whenHidden`: a refusal could never be relaxed later. */
export function pluginPanelMobileWarnings(
  panels: readonly MobilePanel[],
  execution: PluginExecutionProfile
): string[] {
  return panels
    .filter((panel) => panel.mobile === true)
    .flatMap((panel) =>
      panel.ui === 'components'
        ? [
            `${pluginPanelWarningLabel(panel.title)}: mobile applies only to html panels. Orca Mobile does not list this components panel.`
          ]
        : pluginExecutionShowsOnMobile(execution)
          ? []
          : [
              `${pluginPanelWarningLabel(panel.title)}: mobile needs a plugin with a worker (trusted-worker). Orca Mobile does not list this panel.`
            ]
    )
}
