import type { ExecutionHostId } from '../execution-host'
import type { GlobalSettings } from '../../settings/global-settings-types'

export const HOST_SIDEBAR_ICON_NAMES = ['server', 'laptop', 'monitor', 'cloud'] as const
export type HostSidebarIconName = (typeof HOST_SIDEBAR_ICON_NAMES)[number]
const HOST_SIDEBAR_ICON_NAME_SET: ReadonlySet<string> = new Set(HOST_SIDEBAR_ICON_NAMES)

export const HOST_SIDEBAR_DISPLAY_MODES = [
  'default',
  'icon-label',
  'name-only',
  'icon-only'
] as const
export type HostSidebarDisplayMode = (typeof HOST_SIDEBAR_DISPLAY_MODES)[number]
const HOST_SIDEBAR_DISPLAY_MODE_SET: ReadonlySet<string> = new Set(HOST_SIDEBAR_DISPLAY_MODES)

export type HostSidebarAppearance = {
  icon: HostSidebarIconName
  displayMode: HostSidebarDisplayMode
}

export const DEFAULT_HOST_SIDEBAR_APPEARANCE: HostSidebarAppearance = {
  icon: 'server',
  displayMode: 'default'
}

function isIcon(value: unknown): value is HostSidebarIconName {
  return typeof value === 'string' && HOST_SIDEBAR_ICON_NAME_SET.has(value)
}

function isDisplayMode(value: unknown): value is HostSidebarDisplayMode {
  return typeof value === 'string' && HOST_SIDEBAR_DISPLAY_MODE_SET.has(value)
}

/** Appearance is always keyed by the stable execution-host identity, never its user-facing alias. */
export function getHostSidebarAppearance(
  settings: Pick<GlobalSettings, 'hostSettingOverrides'> | null | undefined,
  hostId: ExecutionHostId
): HostSidebarAppearance {
  const override = settings?.hostSettingOverrides?.[hostId]
  return {
    icon: isIcon(override?.sidebarIcon)
      ? override.sidebarIcon
      : DEFAULT_HOST_SIDEBAR_APPEARANCE.icon,
    displayMode: isDisplayMode(override?.sidebarDisplayMode)
      ? override.sidebarDisplayMode
      : DEFAULT_HOST_SIDEBAR_APPEARANCE.displayMode
  }
}
