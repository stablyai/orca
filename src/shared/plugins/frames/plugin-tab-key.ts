import { isPluginManifestId, isSafePluginId } from '../installation/plugin-id-format'

// Pure boot-path predicates avoid pulling Zod and manifest schemas into renderer sidebar startup.

/** Canonical install identity: `<publisher>.<id>` (also the install dir name). */
export function isQualifiedPluginKey(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 2) {
    return false
  }
  return isSafePluginId(parts[0]!) && isSafePluginId(parts[1]!)
}

/** Sidebar tab key for a plugin panel: `plugin:<publisher>.<id>/<panelId>`. */
export function pluginPanelTabKey(qualifiedKey: string, panelId: string): `plugin:${string}` {
  return `plugin:${qualifiedKey}/${panelId}`
}

export function isPluginPanelTabKey(tab: string): tab is `plugin:${string}` {
  if (!tab.startsWith('plugin:')) {
    return false
  }
  const rest = tab.slice('plugin:'.length)
  const [qualifiedKey, panelId, ...extra] = rest.split('/')
  return (
    extra.length === 0 &&
    !!qualifiedKey &&
    !!panelId &&
    isQualifiedPluginKey(qualifiedKey) &&
    isPluginManifestId(panelId)
  )
}

const PAGE_ARRANGEMENT_PREFIX = 'page:'

/** A plugin page's id in the saved activity-bar lists; the right sidebar shares them and skips it. */
export function pluginPageArrangementId(tabKey: string): string {
  return `${PAGE_ARRANGEMENT_PREFIX}${tabKey}`
}

export function isPluginPageArrangementId(id: string): boolean {
  return id.startsWith(PAGE_ARRANGEMENT_PREFIX)
}
