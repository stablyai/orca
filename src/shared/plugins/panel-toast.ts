import { PLUGIN_DECLARATIVE_TONES } from './declarative/plugin-declarative-prop-schemas'

/** A panel's own, transient notice. It is drawn at the top of the calling plugin panel, not in
 *  the window's toast stack, so the feedback stays beside the change that caused it. */

export const PANEL_TOAST_TITLE_MAX_LENGTH = 120
export const PANEL_TOAST_BODY_MAX_LENGTH = 500
export const PANEL_TOAST_DURATION_MS = 4_000
/** How long a panel toast request may wait for its panel before the renderer refuses it. */
export const PANEL_TOAST_ACCEPT_MS = 5_000

/** The declarative tone vocabulary, reused so a notice and a panel share one set of words. */
export const PANEL_TOAST_TONES = PLUGIN_DECLARATIVE_TONES

export type PanelToastTone = (typeof PANEL_TOAST_TONES)[number]

export type PanelToast = {
  title: string
  body?: string
  tone?: PanelToastTone
}
