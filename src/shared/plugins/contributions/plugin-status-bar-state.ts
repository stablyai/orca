import type { PluginHostPanel } from '../plugin-list-entry'
import type { PluginStatusBarItemPatch } from './plugin-status-bar-item-contribution'

/** Runtime changes workers made, by plugin key then item id, icons split like a panel's; main
 *  pushes it to the renderer. */
export type PluginStatusBarOverrides = Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        Omit<PluginStatusBarItemPatch, 'icon'> & Pick<PluginHostPanel, 'icon' | 'iconPath'>
      >
    >
  >
>

/** main → renderer: a new PluginStatusBarOverrides snapshot. */
export const PLUGIN_STATUS_BAR_CHANGED_CHANNEL = 'plugins:statusBarChanged'
