import {
  AUTO_REPO_COLORS,
  normalizeRepoBadgeColor
} from '../repository/appearance/repo-badge-color'
import { displayableFaviconUrl } from './browser-favicon-url'
import { redactKagiSessionToken } from './navigation/browser-url'
import {
  isHttpDefaultLocalHostname,
  isHttpDefaultLocalIpv6
} from './navigation/http-default-local-host'

/** A website with its own icon beside the plugin pages. It opens in Orca's browser, never in a plugin frame. */
export type PinnedWebsite = {
  id: string
  url: string
  name: string
  /** `letter` shows the name's first letter on `color`; `site` does too until the site's icon is known. */
  icon: 'site' | 'letter'
  iconUrl: string | null
  color: string
  /** Browser profile whose logins it uses; null is the one browser tabs use. */
  profileId: string | null
  /** Where links that ask for a new tab open. */
  links: 'orca' | 'system'
  /** The one-time sign-in guide was answered, or not needed. */
  signInGuideSeen?: true
}

export type PinnedWebsiteSettings = {
  pinnedWebsites?: PinnedWebsite[]
}

export const MAX_PINNED_WEBSITES = 50
export const MAX_PINNED_WEBSITE_NAME_LENGTH = 40
const MAX_URL_LENGTH = 4096
/** Icons are saved with the settings, so the window shrinks inline ones before saving. */
export const MAX_PINNED_WEBSITE_ICON_LENGTH = 32 * 1024

/** The owner of pinned websites' browser records: not a workspace, so nothing lists or saves them as tabs. */
export const PINNED_WEBSITES_OWNER_ID = 'pinned-websites'

const WEBSITE_PAGE_PREFIX = 'website:'
export type WebsitePageKey = `website:${string}`

export const websitePageKey = (id: string): WebsitePageKey => `${WEBSITE_PAGE_PREFIX}${id}`
export const isWebsitePageKey = (key: string): key is WebsitePageKey =>
  key.startsWith(WEBSITE_PAGE_PREFIX)
export const websiteIdOfPageKey = (key: WebsitePageKey): string =>
  key.slice(WEBSITE_PAGE_PREFIX.length)

export const hasPinnedWebsite = (
  settings: PinnedWebsiteSettings | null | undefined,
  key: WebsitePageKey
): boolean => settings?.pinnedWebsites?.some((site) => site.id === websiteIdOfPageKey(key)) === true

export type PinnedWebsiteAddress =
  | { kind: 'empty' }
  | { kind: 'not-address' }
  | { kind: 'blocked-scheme'; scheme: string }
  | { kind: 'credentials' }
  | { kind: 'insecure'; httpsUrl: string }
  | { kind: 'ok'; url: string; local: boolean }

const isLocalHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  isHttpDefaultLocalHostname(hostname) ||
  (hostname.startsWith('[') && isHttpDefaultLocalIpv6(hostname))

/** The one rule for what can be pinned: https anywhere, http only on this computer or its network. */
export function parsePinnedWebsiteAddress(raw: string): PinnedWebsiteAddress {
  const text = raw.trim()
  if (!text) {
    return { kind: 'empty' }
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase()
  const hasWebScheme = /^https?:\/\//i.test(text)
  // `localhost:3000` and `example.com:8443` also look like a scheme.
  const isHostAndPort = /^[\w.-]+:\d+(?:[/?#]|$)/.test(text)
  if (scheme && !hasWebScheme && !isHostAndPort) {
    return { kind: 'blocked-scheme', scheme }
  }
  if (/\s/.test(text) || text.length > MAX_URL_LENGTH) {
    return { kind: 'not-address' }
  }
  let url: URL
  try {
    url = new URL(hasWebScheme ? text : `https://${text}`)
    if (!hasWebScheme && isLocalHost(url.hostname)) {
      url = new URL(`http://${text}`)
    }
  } catch {
    return { kind: 'not-address' }
  }
  const local = isLocalHost(url.hostname)
  if (!local && !url.hostname.includes('.') && !url.hostname.startsWith('[')) {
    return { kind: 'not-address' }
  }
  if (url.username || url.password) {
    return { kind: 'credentials' }
  }
  if (url.protocol === 'http:' && !local) {
    url.protocol = 'https:'
    return { kind: 'insecure', httpsUrl: url.href }
  }
  return { kind: 'ok', url: redactKagiSessionToken(url.href), local }
}

const withoutWww = (host: string): string => host.replace(/^www\./, '')

export function pinnedWebsiteHost(url: string): string {
  try {
    return withoutWww(new URL(url).host)
  } catch {
    return url
  }
}

/** The address without its scheme, `www.` or a bare trailing slash. */
export function pinnedWebsiteDisplayUrl(url: string): string {
  return withoutWww(url.replace(/^https?:\/\//i, '')).replace(/^([^/?#]+)\/$/, '$1')
}

// The registry half of endings like .co.uk, and hosts that name nothing.
const GENERIC_LABEL = /^(?:www|com|co|org|net|ac|gov|edu)$/

/** A name from the address alone, used until the site says its own. */
export function pinnedWebsiteNameFromUrl(url: string): string {
  const { hostname, host } = new URL(url)
  if (isLocalHost(hostname)) {
    return host
  }
  const label = hostname.split('.').findLast((part) => !GENERIC_LABEL.test(part))
  const name = label ?? withoutWww(hostname)
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, MAX_PINNED_WEBSITE_NAME_LENGTH)
}

/** The same site always starts on the same color. */
export function pinnedWebsiteColor(url: string): string {
  let hash = 7
  for (const character of pinnedWebsiteHost(url)) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  return AUTO_REPO_COLORS[hash % AUTO_REPO_COLORS.length]
}

export function pinnedWebsiteIconUrl(iconUrl: unknown): string | null {
  const url = typeof iconUrl === 'string' ? displayableFaviconUrl(iconUrl) : null
  return url && url.length <= MAX_PINNED_WEBSITE_ICON_LENGTH ? url : null
}

function normalizePinnedWebsite(value: unknown): PinnedWebsite | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const site: Partial<Record<keyof PinnedWebsite, unknown>> = value
  const address = typeof site.url === 'string' ? parsePinnedWebsiteAddress(site.url) : null
  if (address?.kind !== 'ok' || typeof site.id !== 'string' || !/^[\w-]{1,64}$/.test(site.id)) {
    return null
  }
  const { url } = address
  const name =
    typeof site.name === 'string' ? site.name.trim().slice(0, MAX_PINNED_WEBSITE_NAME_LENGTH) : ''
  return {
    id: site.id,
    url,
    name: name || pinnedWebsiteNameFromUrl(url),
    icon: site.icon === 'letter' ? 'letter' : 'site',
    iconUrl: pinnedWebsiteIconUrl(site.iconUrl),
    color: normalizeRepoBadgeColor(site.color) ?? pinnedWebsiteColor(url),
    profileId: typeof site.profileId === 'string' && site.profileId ? site.profileId : null,
    links: site.links === 'system' ? 'system' : 'orca',
    ...(site.signInGuideSeen === true ? { signInGuideSeen: true as const } : {})
  }
}

/** Drops entries that can't be opened and repeated ids, so one bad entry never costs the others. */
export function normalizePinnedWebsites(value: unknown): PinnedWebsite[] {
  const sites = new Map<string, PinnedWebsite>()
  for (const entry of Array.isArray(value) ? value : []) {
    const site = normalizePinnedWebsite(entry)
    if (site && !sites.has(site.id) && sites.size < MAX_PINNED_WEBSITES) {
      sites.set(site.id, site)
    }
  }
  return [...sites.values()]
}
