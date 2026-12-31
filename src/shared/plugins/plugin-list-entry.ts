import type { PluginBlockNotice } from './catalog/plugin-kill-list'
import type { PluginCatalogType } from './catalog/plugin-catalog-types'
import type { PluginExecutionProfile } from './contributions/plugin-execution-profile'
import type { ResolvedPluginPanelPathIcon } from './contributions/plugin-panel-path-icon'
import type { PluginHostImages } from './images/plugin-image-url'
import type { PluginStatusBarItemContribution } from './contributions/plugin-status-bar-item-contribution'

/** One installed plugin as main projects it for every client (preload IPC and the `plugins.list`
 *  RPC). Optional fields are absent on older hosts, so paired clients must tolerate them. */

export type PluginHostPanel = {
  id: string
  title: string
  /** Lucide icon name declared in the plugin manifest. */
  icon?: string
  /** Inline SVG path icon, defaults applied. Absent on older hosts; older clients ignore it and
   *  show `puzzle`, which is why it does not reuse `icon`. */
  iconPath?: ResolvedPluginPanelPathIcon
  tabKey: `plugin:${string}`
  /** The html panel's manifest set `whenHidden: "keep"`. Absent when it did not, and on older
   *  hosts, which close a hidden panel as before. */
  retainWhenHidden?: true
}

export type PluginHostTaskSource = {
  id: string
  title: string
  /** Lucide icon name declared in the plugin manifest. */
  icon?: string
  /** Inline SVG path icon, defaults applied. */
  iconPath?: ResolvedPluginPanelPathIcon
  /** Stable selection key (`plugin:<publisher>.<id>/<sourceId>`). */
  sourceKey: `plugin:${string}`
  /** Git hosting domains this task source serves (lowercased bare hostnames). */
  repoHosts?: string[]
  /** Offered as fallback when a built-in Git host source has no eligible repos or errors. */
  fallback?: true
  /** The html task source's manifest set `whenHidden: "keep"`. */
  retainWhenHidden?: true
}

/** pending awaits consent; idle defers worker startup; errored exhausted retries or failed startup. */
export type PluginHostStatus =
  | 'running'
  | 'restarting'
  | 'idle'
  | 'pending'
  | 'disabled'
  | 'errored'
  | 'invalid'

export type PluginHostCustomEditor = {
  id: string
  title: string
  extensions: string[]
  filenames: string[]
  priority: 'default' | 'option'
  /** Absent on hosts that predate byte editors: text. */
  contentKind?: 'text' | 'bytes'
  /** Absent on hosts that predate the field: `any`. */
  frame?: 'any' | 'isolated'
  /** orca-plugin-image URL of the editor's tab icon; absent when it declares none. */
  icon?: string
}

export type PluginHostNewFile = {
  id: string
  title: string
  /** Suffix, with the dot, of the untitled file it creates. */
  extension: string
  /** orca-plugin-image URL; absent when it declares none. */
  icon?: string
}

type PluginHostFont = {
  /** The manifest's family name; clients register it as `pluginFontFamilyName`. */
  family: string
  faces: {
    /** orca-plugin-image URL main serves while the plugin is enabled. */
    url: string
    weight: string
    style: 'normal' | 'italic'
  }[]
}

export type PluginHostListEntry = {
  pluginKey: string
  consentFingerprint: string | null
  name: string
  version: string
  publisher: string
  managedByTeams?: string[]
  description?: string
  /** The verified execution profile from the installed manifest; absent for invalid entries and
   *  on hosts that predate it. Never infer it from the plugin's contents. */
  execution?: PluginExecutionProfile
  /** What the installed manifest contributes; absent on hosts that predate it. */
  types?: readonly PluginCatalogType[]
  /** Declared images (format 2 manifests), as orca-plugin-image URLs main serves. */
  images?: PluginHostImages
  /** SPDX license expression from the manifest. */
  license?: string
  homepage?: string
  repository?: string
  status: PluginHostStatus
  needsReconsent: boolean
  requiredByTeam?: true
  error?: string
  isDev: boolean
  /** Dev folders: file changes the host had seen when it last loaded the folder, so a client can
   *  tell a reload happened. Absent on older hosts and installed plugins. */
  devChangeCount?: number
  official: boolean
  bundled: boolean
  capabilities: { kind: string; description: string }[]
  panels: PluginHostPanel[]
  /** Absent on hosts that predate plugin task sources. */
  taskSources?: PluginHostTaskSource[]
  /** Absent on hosts that predate custom editors. */
  customEditors?: PluginHostCustomEditor[]
  /** Absent on hosts that predate new-file templates. */
  newFiles?: PluginHostNewFile[]
  /** Absent on hosts that predate plugin fonts. */
  fonts?: PluginHostFont[]
  commands: {
    id: string
    title: string
    // Why `worktree`: hosts from before the rename to `workspace` still send it.
    context: 'global' | 'workspace' | 'worktree'
    handler: { type: 'built-in'; action: string } | { type: 'worker' }
    keybindings: { key: string; when: 'global' | 'workspace' | 'worktree' }[]
    /** The built-in action it runs in place of; absent on older hosts. */
    replaces?: string
    /** Another plugin, installed earlier, replaces the same action, so this one does not. */
    replacedBy?: string
  }[]
  /** The manifest's status bar items; a worker's changes arrive separately. Absent on older hosts. */
  statusBarItems?: PluginStatusBarItemContribution[]
  /** The hooks its manifest lists, so a window can skip asking when none applies. Absent on older
   *  hosts. */
  hooks?: string[]
  hasWorker: boolean
  /** The MCP servers its manifest adds, each with its URL or command line. Absent on older hosts. */
  mcpServers?: { name: string; detail: string }[]
  /** The chat apps its manifest adds. Absent when it adds none, and on older hosts. */
  chatApps?: { id: string; name: string }[]
  vmRecipes?: {
    id: string
    name: string
    description?: string
    commands: {
      phase: 'create' | 'suspend' | 'resume' | 'destroy'
      command: string
    }[]
  }[]
  restarts: number
  blockedByKillList?: PluginBlockNotice
  source?: {
    kind: 'local-path' | 'git' | 'marketplace' | 'bundled'
    reference: string
    /** Structured install location; absent on older hosts and non-Git installs. */
    url?: string
    path?: string
    /** The catalog's repository claim for this release; not verified authorship. */
    authorRepository?: string
    resolvedCommit: string | null
    contentHash: string
    /** `ref` is the catalog's ref, so a client can join to the exact catalog source. */
    marketplace?: { reference: string; ref?: string; resolvedCommit: string }
  }
}
