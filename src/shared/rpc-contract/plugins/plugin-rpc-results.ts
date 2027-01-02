import type {
  PluginDevEmitResult,
  PluginDevHookResult,
  PluginDevLoadResult,
  PluginDevRequestResult
} from '../../plugins/events/plugin-dev-replies'
import type {
  PluginCliCatalogEntry,
  PluginCliInstallOutcome,
  PluginCliUpdateAllResult,
  PluginCliUpdateOutcome
} from '../../plugins/installation/plugin-cli-replies'
import type { PluginHostListEntry, PluginPhoneListEntry } from '../../plugins/plugin-list-entry'
import type {
  PluginChromeShotResult,
  PluginEditorShotResult,
  PluginShotNotShown,
  PluginShotReplayResult,
  PluginShotResult,
  PluginViewOpenResult
} from '../../plugins/view/plugin-view-replies'

/** Null when the host no longer lists the plugin it just changed. */
type WithListEntry = { plugin: PluginHostListEntry | null }

export type PluginRpcResults = {
  'plugins.catalogAdd': { added: boolean; catalog: PluginCliCatalogEntry }
  'plugins.catalogList': PluginCliCatalogEntry[]
  'plugins.catalogRemove': { removed: PluginCliCatalogEntry }
  'plugins.devEmit': PluginDevEmitResult
  'plugins.devHook': PluginDevHookResult
  'plugins.devInspect': { pluginKey: string; opened: number }
  'plugins.devLoad': PluginDevLoadResult & WithListEntry
  'plugins.devRequest': PluginDevRequestResult
  'plugins.devUnload': { path: string; pluginKey: string | null }
  'plugins.getLogs': {
    pluginKey: string
    lines: { ts: number; level: 'info' | 'warn' | 'error'; line: string }[]
    /** Every stable release sends it; the log follower still copes without it. */
    cursor?: string
  }
  'plugins.install': PluginCliInstallOutcome & WithListEntry
  /** A phone (`callerScope` mobile) gets only the panels it may open; every other caller, every plugin. */
  'plugins.list': PluginHostListEntry[] | PluginPhoneListEntry[]
  'plugins.open': PluginViewOpenResult
  'plugins.refresh': PluginHostListEntry[]
  'plugins.restart': { pluginKey: string } & WithListEntry
  'plugins.setEnabled': PluginHostListEntry[]
  'plugins.setSystemEnabled': { enabled: boolean; plugins: PluginHostListEntry[] }
  /** Only `ifShown: true` can be answered with `notShown`. */
  'plugins.shot': PluginShotResult | PluginShotNotShown
  'plugins.shotChrome': PluginChromeShotResult
  'plugins.shotEditor': PluginEditorShotResult
  'plugins.shotReplay': PluginShotReplayResult
  'plugins.uninstall': { pluginKey: string; removed: boolean }
  /** Without a `pluginKey`, what became of every install. */
  'plugins.update': PluginCliUpdateAllResult | PluginCliUpdateOutcome
}
