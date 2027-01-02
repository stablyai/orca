import { redactBrowserMetadata } from '../browser/browser-metadata-redaction'
import type { BrowserHistoryEntry } from '../browser/workspaces/browser-workspace-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'
import { redactKagiSessionToken } from '../browser/navigation/browser-url'

export const MAX_BROWSER_HISTORY_ENTRIES = 1000

const normalizedHistoryCache = new WeakMap<readonly BrowserHistoryEntry[], BrowserHistoryEntry[]>()

export function normalizeBrowserHistoryUrl(url: string): string {
  try {
    const parsed = new URL(redactKagiSessionToken(url))
    parsed.hostname = parsed.hostname.toLowerCase()
    parsed.protocol = parsed.protocol.toLowerCase()
    // A bare '?' or '#' carries no value either; only a value keeps its marker.
    if (parsed.search === '') {
      parsed.search = ''
    }
    if (parsed.hash === '') {
      parsed.hash = ''
    }
    let normalized = parsed.toString()
    // Only a path's trailing slash is cosmetic; in a query or hash that slash is part of the value.
    if (parsed.search === '' && parsed.hash === '' && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1)
    }
    return normalized
  } catch {
    return redactKagiSessionToken(url).toLowerCase()
  }
}

export function normalizeBrowserHistoryEntries(
  entries: readonly BrowserHistoryEntry[]
): BrowserHistoryEntry[] {
  const cached = normalizedHistoryCache.get(entries)
  if (cached) {
    return cached
  }
  const seen = new Set<string>()
  const normalizedEntries: BrowserHistoryEntry[] = []
  // Persisted history may be unordered; normalize only until the retained cap is filled.
  const candidates = [...entries].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)

  for (const candidate of candidates) {
    const entry = redactBrowserMetadata(candidate)
    const safeUrl = redactKagiSessionToken(entry.url)
    const key = normalizeBrowserHistoryUrl(safeUrl)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    normalizedEntries.push(
      entry.url === safeUrl && entry.normalizedUrl === key
        ? entry
        : { ...entry, url: safeUrl, normalizedUrl: key }
    )
    if (normalizedEntries.length >= MAX_BROWSER_HISTORY_ENTRIES) {
      break
    }
  }
  normalizedHistoryCache.set(normalizedEntries, normalizedEntries)
  return normalizedEntries
}

export function pruneWorkspaceSessionBrowserHistory(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  if (!session.browserUrlHistory || normalizedHistoryCache.has(session.browserUrlHistory)) {
    return session
  }
  const browserUrlHistory = normalizeBrowserHistoryEntries(session.browserUrlHistory)
  if (
    browserUrlHistory.length === session.browserUrlHistory.length &&
    browserUrlHistory.every((entry, index) => entry === session.browserUrlHistory?.[index])
  ) {
    normalizedHistoryCache.set(session.browserUrlHistory, browserUrlHistory)
    return session
  }
  return { ...session, browserUrlHistory }
}
