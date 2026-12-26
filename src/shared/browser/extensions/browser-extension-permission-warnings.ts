/**
 * Which access raises an install warning, after Chromium's permission messages. Main compares
 * warnings to decide whether an update must ask again; the renderer words them. Permissions with
 * no warning in Chrome (storage, alarms, offscreen, …) map to null.
 */

export type BrowserExtensionPermissionWarning =
  | 'history'
  | 'historyWrite'
  | 'bookmarks'
  | 'clipboardRead'
  | 'clipboardWrite'
  | 'downloads'
  | 'nativeMessaging'
  | 'notifications'
  | 'privacy'
  | 'management'
  | 'proxy'
  | 'contentSettings'
  | 'geolocation'
  | 'topSites'
  | 'blockContent'
  | 'debugger'
  | 'screenCapture'
  | 'email'

/** The access lists an install prompt and an update check work from. */
export type BrowserExtensionAccessLists = {
  permissions: string[]
  hostPermissions: string[]
}

export function browserExtensionPermissionWarning(
  permission: string
): BrowserExtensionPermissionWarning | null {
  switch (permission) {
    case 'tabs':
    case 'webNavigation':
    case 'declarativeNetRequestFeedback':
      return 'history'
    case 'history':
      return 'historyWrite'
    case 'bookmarks':
    case 'clipboardRead':
    case 'clipboardWrite':
    case 'downloads':
    case 'nativeMessaging':
    case 'notifications':
    case 'privacy':
    case 'management':
    case 'proxy':
    case 'contentSettings':
    case 'geolocation':
    case 'topSites':
    case 'debugger':
      return permission
    case 'declarativeNetRequest':
      return 'blockContent'
    case 'desktopCapture':
    case 'tabCapture':
      return 'screenCapture'
    case 'identity.email':
      return 'email'
    default:
      return null
  }
}

const HOST_PATTERN_REGEX = /^([^:]+):\/\/([^/]*)/

/** `*://*.example.com/*` → `*.example.com`; null when the pattern covers every site. */
export function browserExtensionHostLabel(pattern: string): string | null {
  if (pattern === '<all_urls>') {
    return null
  }
  const match = HOST_PATTERN_REGEX.exec(pattern)
  if (!match) {
    return null
  }
  // Why: Chromium treats `file:///*`, `file://*` and `file://*/*` as local files only, not every website.
  if (match[1].toLowerCase() === 'file') {
    return 'file://'
  }
  const host = match[2].toLowerCase()
  if (host === '*' || host === '') {
    return null
  }
  return host
}

function isWildcardHostLabel(label: string): boolean {
  return label.startsWith('*.') && label.length > 2 && !label.startsWith('*.*.')
}

function hostLabelCovers(granted: string, candidate: string): boolean {
  if (granted === candidate) {
    return true
  }
  if (!isWildcardHostLabel(granted)) {
    return false
  }
  return candidate === granted.slice(2) || candidate.endsWith(granted.slice(1))
}

export type BrowserExtensionHostWarning =
  | { kind: 'allSites' }
  | { kind: 'sites'; hosts: string[] }
  | null

export function browserExtensionHostWarning(
  hostPermissions: string[]
): BrowserExtensionHostWarning {
  if (hostPermissions.length === 0) {
    return null
  }
  const labels = hostPermissions.map(browserExtensionHostLabel)
  if (labels.includes(null)) {
    return { kind: 'allSites' }
  }
  const unique = [...new Set(labels.filter((label): label is string => label !== null))]
  const wildcards = unique.filter(isWildcardHostLabel)
  return {
    kind: 'sites',
    hosts:
      wildcards.length === 0
        ? unique
        : unique.filter(
            (label) => !wildcards.some((other) => other !== label && hostLabelCovers(other, label))
          )
  }
}

function permissionWarningCovered(
  warning: BrowserExtensionPermissionWarning,
  granted: ReadonlySet<BrowserExtensionPermissionWarning>
): boolean {
  // Why: Chrome folds "read history" into "read and change history".
  return granted.has(warning) || (warning === 'history' && granted.has('historyWrite'))
}

/**
 * The part of `candidate` whose warnings `granted` does not already show. Empty lists mean an
 * update can apply without asking, as Chrome does when its warning set does not grow.
 */
export function newBrowserExtensionWarnings(
  candidate: BrowserExtensionAccessLists,
  granted: BrowserExtensionAccessLists
): BrowserExtensionAccessLists {
  const grantedWarnings = new Set(
    granted.permissions.map(browserExtensionPermissionWarning).filter((warning) => warning !== null)
  )
  const permissions = candidate.permissions.filter((permission) => {
    const warning = browserExtensionPermissionWarning(permission)
    return warning !== null && !permissionWarningCovered(warning, grantedWarnings)
  })
  const grantedHosts = browserExtensionHostWarning(granted.hostPermissions)
  const hostPermissions =
    grantedHosts?.kind === 'allSites'
      ? []
      : candidate.hostPermissions.filter((pattern) => {
          const label = browserExtensionHostLabel(pattern)
          return (
            label === null ||
            !grantedHosts?.hosts.some((grantedLabel) => hostLabelCovers(grantedLabel, label))
          )
        })
  return { permissions, hostPermissions }
}

export function hasBrowserExtensionWarnings(access: BrowserExtensionAccessLists): boolean {
  return access.permissions.length > 0 || access.hostPermissions.length > 0
}
