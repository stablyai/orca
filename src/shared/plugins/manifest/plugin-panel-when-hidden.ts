import { pluginPanelWarningLabel } from './plugin-panel-icon-fallback'

type WhenHiddenPanel = { title: string; ui?: 'html' | 'components'; whenHidden?: 'close' | 'keep' }
type WhenShownPanel = { title: string; ui?: 'html' | 'components'; whenShown?: 'none' | 'focus' }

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

/** Accepted and ignored for the same reason: a components panel has no page to take the keyboard. */
export function pluginPanelWhenShownWarnings(panels: readonly WhenShownPanel[]): string[] {
  return panels
    .filter((panel) => panel.ui === 'components' && panel.whenShown === 'focus')
    .map(
      (panel) =>
        `${pluginPanelWarningLabel(panel.title)}: whenShown "focus" applies only to html panels. This components panel leaves the keyboard where it is.`
    )
}
