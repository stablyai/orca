import { pluginPanelWarningLabel } from './plugin-panel-icon-fallback'

type MobilePanel = { title: string; ui?: 'html' | 'components'; mobile?: boolean }

/** Accepted rather than refused for the same reason as `whenHidden`: a refusal could never be relaxed later. */
export function pluginPanelMobileWarnings(panels: readonly MobilePanel[]): string[] {
  return panels
    .filter((panel) => panel.ui === 'components' && panel.mobile === true)
    .map(
      (panel) =>
        `${pluginPanelWarningLabel(panel.title)}: mobile applies only to html panels. Orca Mobile does not list this components panel.`
    )
}
