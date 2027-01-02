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
  /** The site's own icon, an image the person chose, or the name's first letter on `color`, which also stands in
   *  for an image that is missing. */
  icon: 'site' | 'custom' | 'letter'
  /** The site's own icon. */
  iconUrl: string | null
  /** A chosen image, always inline. Kept while another icon shows, so it can be picked again. */
  customIconUrl: string | null
  color: string
  /** Browser profile whose logins it uses; null is Default. */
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
const MAX_PINNED_WEBSITE_ICON_LENGTH = 32 * 1024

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
  | { kind: 'too-long' }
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
  if (text.length > MAX_URL_LENGTH) {
    return /\s/.test(text.slice(0, MAX_URL_LENGTH)) ? { kind: 'not-address' } : { kind: 'too-long' }
  }
  if (/\s/.test(text)) {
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
    if (url.href.length > MAX_URL_LENGTH) {
      return { kind: 'too-long' }
    }
    return { kind: 'insecure', httpsUrl: url.href }
  }
  const normalized = redactKagiSessionToken(url.href)
  if (normalized.length > MAX_URL_LENGTH) {
    return { kind: 'too-long' }
  }
  return { kind: 'ok', url: normalized, local }
}

const withoutWww = (host: string): string => host.replace(/^www\./, '')

export function pinnedWebsiteHost(url: string): string {
  try {
    return withoutWww(new URL(url).host)
  } catch {
    return url
  }
}

/** Whether two addresses refer to the same document, differing at most in their `#` fragment. */
export function isSamePinnedWebsiteDocument(a: string, b: string): boolean {
  try {
    const left = new URL(a)
    const right = new URL(b)
    left.hash = ''
    right.hash = ''
    return left.href === right.href
  } catch {
    return false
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
  // Only an IP address ends in a digit or a bracket.
  if (isLocalHost(hostname) || /[\d\]]$/.test(hostname)) {
    return host
  }
  // The last label is the registry: linear.app is Linear, not App.
  const label = hostname
    .split('.')
    .slice(0, -1)
    .findLast((part) => !GENERIC_LABEL.test(part))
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

/** The image a website shows, or null for its letter. */
export function pinnedWebsiteImage(
  site: Pick<PinnedWebsite, 'icon' | 'iconUrl' | 'customIconUrl'>
): string | null {
  return site.icon === 'site' ? site.iconUrl : site.icon === 'custom' ? site.customIconUrl : null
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
  const customIcon = pinnedWebsiteIconUrl(site.customIconUrl)
  const customIconUrl = customIcon?.startsWith('data:') ? customIcon : null
  const name =
    typeof site.name === 'string' ? site.name.trim().slice(0, MAX_PINNED_WEBSITE_NAME_LENGTH) : ''
  return {
    id: site.id,
    url,
    name: name || pinnedWebsiteNameFromUrl(url),
    icon: site.icon === 'letter' || (site.icon === 'custom' && customIconUrl) ? site.icon : 'site',
    iconUrl: pinnedWebsiteIconUrl(site.iconUrl),
    customIconUrl,
    color: normalizeRepoBadgeColor(site.color) ?? pinnedWebsiteColor(url),
    profileId: typeof site.profileId === 'string' && site.profileId ? site.profileId : null,
    links: site.links === 'system' ? 'system' : 'orca',
    ...(site.signInGuideSeen === true ? { signInGuideSeen: true as const } : {})
  }
}

/** Whether every entry is already as it would be saved, field by field. */
export function arePinnedWebsitesIntact(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false
  }
  const sites = normalizePinnedWebsites(value)
  return (
    sites.length === value.length &&
    sites.every((site, index) =>
      Object.entries(site).every(([field, saved]) => Reflect.get(value[index], field) === saved)
    )
  )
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
