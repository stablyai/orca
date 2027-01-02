import type { PluginShotActResult } from './plugin-shot-acts'
import type {
  PluginChromeRegion,
  PluginViewColorScheme,
  PluginViewDrawnPanel
} from './plugin-view-protocol'

export type PluginViewOpenResult =
  | {
      pluginKey: string
      kind: 'panel'
      panelId: string
      title: string
      /** A full-width page instead of a right-sidebar tab. Absent for tabs, and on older hosts. */
      placement?: 'page'
    }
  | { pluginKey: string; kind: 'editor'; editorId: string; title: string; filePath: string }

export type PluginShotResult = {
  pluginKey: string
  panelId: string
  title: string
  ui: PluginViewDrawnPanel['ui']
  /** Base64 PNG, one pixel per window point. */
  png: string
  width: number
  height: number
  colorScheme: PluginViewColorScheme
  themeApplied: boolean
  /** Why `--theme` was not applied, when it was asked for and not applied. */
  themeReason?: string
  /** False when the panel had not finished drawing by the timeout. */
  settled: boolean
  /** Errors the panel logged during the capture and the banner it shows, if any. */
  errors: string[]
  /** Host calls (`plugin.request` included) still unanswered at the capture; components only. */
  pendingRequests?: number
  /** One result per `acts` entry, when acts were asked for. */
  actions?: PluginShotActResult[]
  /** With acts: the panel's atoms were put back after the capture (false: its guest reloaded). */
  restored?: boolean
  /** A page-panel shot opened the page because it was not already showing. */
  openedPage?: true
}

/** `ifShown` and the panel was not on screen: nothing was opened, switched or captured. */
export type PluginShotNotShown = {
  pluginKey: string
  panelId: string
  title: string
  notShown: string
}

/** `shot --scenario`: a shot of the tree the CLI drew, apart from the plugin. */
export type PluginShotReplayResult = PluginShotResult & { replay: true; scenario: string }

export type PluginEditorShotResult = {
  pluginKey: string
  editorId: string
  title: string
  filePath: string
  /** Base64 PNG, one pixel per window point. */
  png: string
  width: number
  height: number
  colorScheme: PluginViewColorScheme
  themeApplied: boolean
  themeReason?: string
  /** The editor got its document before the capture. */
  settled: boolean
  /** It asked for its document within 5 s; false fails the CLI. */
  subscribed: boolean
  /** What it threw or logged as errors (content-policy blocks included) during the capture. */
  errors: string[]
  /** How many `acts` were sent. */
  acted?: number
  /** The acts ran on a temporary copy, so the file itself was never changed. */
  copy?: true
}

export type PluginChromeShotResult = {
  pluginKey: string
  region: PluginChromeRegion
  /** Base64 PNG, one pixel per window point. */
  png: string
  width: number
  height: number
  colorScheme: PluginViewColorScheme
  themeApplied: boolean
  themeReason?: string
  /** What the plugin logged as errors during the capture. */
  errors: string[]
}
