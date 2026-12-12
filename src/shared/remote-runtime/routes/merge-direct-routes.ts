import { directRouteNetwork, normalizeDirectAddress } from './direct-route-address'
import { MAX_ROUTES, type DirectRoute, type RoutePreferences } from './route-preferences'

const priority = { lan: 0, vpn: 1, custom: 2 }

/** A missing/invalid snapshot is not evidence a previously usable interface disappeared. */
export function mergeDirectRoutes(
  current: RoutePreferences,
  paired: string,
  endpoints: readonly string[],
  verifiedId: string | null
): RoutePreferences {
  const reported = new Set<string>()
  for (const endpoint of endpoints.slice(0, MAX_ROUTES)) {
    if (!/^wss?:\/\//i.test(endpoint)) {
      continue
    }
    const url = normalizeDirectAddress(endpoint)
    if (url && (!/^wss:/i.test(paired) || url.startsWith('wss:'))) {
      reported.add(url)
    }
  }
  if (!reported.size) {
    return current
  }
  const pairedKey = normalizeDirectAddress(paired)
  const key = (r: DirectRoute): string | null => r.url ?? pairedKey
  const confirmed = current.routes.find((r) => r.id === verifiedId)
  const canPrune = confirmed && reported.has(key(confirmed) ?? '')
  const routes: DirectRoute[] = []
  const seen = new Set(current.hiddenKeys)
  for (const r of current.routes) {
    const url = key(r)
    if (url) {
      seen.add(url)
    }
    if (r.source === 'manual' || !url) {
      routes.push(url && reported.has(url) && !r.reported ? { ...r, reported: true } : r)
    } else if (reported.has(url)) {
      const firstReport = r.source === 'paired' && !r.reported
      routes.push(r.missing || firstReport ? { ...r, reported: true, missing: undefined } : r)
    } else if ((r.source === 'learned' || r.reported) && r.id !== verifiedId) {
      const missing = Math.min(3, (r.missing ?? 0) + 1)
      if (missing < 3 || !canPrune || !r.url || r.id === current.pinnedId || current.orderEdited) {
        routes.push(missing === r.missing ? r : { ...r, missing })
      }
    } else {
      routes.push(r)
    }
  }
  let added = 0
  for (const url of reported) {
    if (!seen.has(url) && routes.length < MAX_ROUTES) {
      routes.push({ id: `r${current.revision + 1}-${added++}`, url, source: 'learned' })
    }
  }
  if (!current.orderEdited) {
    const rank = (r: DirectRoute): number =>
      r.missing ? 3 : priority[directRouteNetwork(r.url ?? paired)]
    routes.sort((a, b) => rank(a) - rank(b))
  }
  if (routes.length === current.routes.length && routes.every((r, i) => current.routes[i] === r)) {
    return current
  }
  return { ...current, revision: current.revision + 1, routes }
}
