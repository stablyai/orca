import { pluginPanelWarningLabel } from './plugin-panel-icon-fallback'

type WhenHiddenPanel = { title: string; ui?: 'html' | 'components'; whenHidden?: 'close' | 'keep' }

/**
 * A components panel accepts `whenHidden` but keeps nothing (its page is a hidden module runner),
 * so say so. Why accept rather than refuse: a refusal could never be relaxed later without a host
 * at the field's since version rejecting manifests whose floor says they are fine.
 */
export function pluginPanelWhenHiddenWarnings(panels: readonly WhenHiddenPanel[]): string[] {
  return panels
    .filter((panel) => panel.ui === 'components' && panel.whenHidden === 'keep')
    .map(
      (panel) =>
        `${pluginPanelWarningLabel(panel.title)}: whenHidden "keep" applies only to html panels. This components panel closes when hidden.`
    )
}
