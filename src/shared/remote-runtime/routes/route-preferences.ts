import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MAX_ROUTE_URL_LENGTH,
  normalizeDirectAddress,
  directRouteNetwork,
  visibleRouteAddress,
  type RouteNetwork
} from './direct-route-address'

export const MAX_ROUTES = 64
export const MAX_HIDDEN_ROUTES = 128
const routeId = () =>
  z
    .string()
    .regex(/^(?:paired|r\d+-\d+)$/)
    .max(48)
const savedUrl = () =>
  z
    .string()
    .max(MAX_ROUTE_URL_LENGTH)
    .refine((url) => normalizeDirectAddress(url) === url)

export const RoutePreferencesSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      revision: z.number().int().nonnegative(),
      orderEdited: z.boolean(),
      pinnedId: routeId().nullable(),
      hiddenKeys: z.array(savedUrl()).max(MAX_HIDDEN_ROUTES),
      routes: z
        .array(
          z.object({
            id: routeId(),
            // Exactly one route references the original endpoint, which may contain a private proxy path.
            url: savedUrl().optional(),
            source: z.enum(['paired', 'manual', 'learned']),
            reported: z.literal(true).optional(),
            missing: z.number().int().min(1).max(3).optional()
          })
        )
        .min(1)
        .max(MAX_ROUTES)
    })
    .refine(
      ({ routes, pinnedId, hiddenKeys }) =>
        new Set(routes.map((r) => r.id)).size === routes.length &&
        new Set(routes.map((r) => r.url)).size === routes.length &&
        routes.some((r) => r.url === undefined) &&
        routes.every((r) => !r.url || (r.source !== 'paired' && !hiddenKeys.includes(r.url))) &&
        (!pinnedId || routes.some((r) => r.id === pinnedId))
    )
)

export type RoutePreferences = z.infer<typeof RoutePreferencesSchema>
export type DirectRoute = RoutePreferences['routes'][number]

export const RouteEditSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('save'),
      id: routeId().optional(),
      address: z.string().max(MAX_ROUTE_URL_LENGTH),
      allowInsecure: z.boolean().optional()
    }),
    z.object({ kind: z.literal('remove'), id: routeId() }),
    z.object({ kind: z.literal('pin'), id: routeId().nullable() }),
    z.object({ kind: z.literal('reorder'), ids: z.array(routeId()).min(1).max(MAX_ROUTES) }),
    z.object({ kind: z.literal('restore') })
  ])
)
export type RouteEdit = z.infer<typeof RouteEditSchema>
export type RouteNotice = 'restorePending' | 'automaticOffline' | 'switchPending'

export type RouteProblem =
  | 'invalid'
  | 'duplicate'
  | 'last'
  | 'limit'
  | 'insecure'
  | 'conflict'
  | 'unreachable'
  | 'trust'
  | 'authorization'
  | 'cancelled'
  | 'unsupported'

export class RouteError extends Error {
  constructor(readonly problem: RouteProblem) {
    super(`route_${problem}`)
  }
}

export type RouteHealth = { problem?: RouteProblem; elapsedMs?: number }
export type RouteRow = RouteHealth & {
  id: string
  source: DirectRoute['source']
  network: RouteNetwork
  address: string
  stale: boolean
}
export type RouteSnapshot = {
  revision: number
  routes: RouteRow[]
  pinnedId: string | null
  activeId: string | null
  tryingId: string | null
  temporary: boolean
  hasHidden: boolean
  secure: boolean
}

export function routePreferences(
  paired: string,
  saved?: RoutePreferences,
  manual = false
): RoutePreferences {
  const key = normalizeDirectAddress(paired)
  if (saved) {
    const duplicate = saved.routes.find((r) => r.url === key)
    const original = saved.routes.find((r) => !r.url)
    if (!duplicate || !original) {
      return saved
    }
    return {
      ...saved,
      routes: saved.routes.filter((r) => r.id !== duplicate.id),
      pinnedId: saved.pinnedId === duplicate.id ? original.id : saved.pinnedId
    }
  }
  return {
    version: 1,
    revision: 0,
    orderEdited: manual,
    routes: [{ id: 'paired', source: manual ? 'manual' : 'paired' }],
    hiddenKeys: [],
    pinnedId: null
  }
}

export function routeRows(
  prefs: RoutePreferences,
  paired: string,
  health?: ReadonlyMap<string, RouteHealth>
): RouteRow[] {
  return prefs.routes.map((r) => ({
    ...health?.get(r.url ?? paired),
    id: r.id,
    source: r.source,
    stale: !!r.missing,
    address: r.url ?? visibleRouteAddress(paired),
    network: directRouteNetwork(r.url ?? paired)
  }))
}

export function findRoute(prefs: RoutePreferences, id: string): DirectRoute {
  const route = prefs.routes.find((r) => r.id === id)
  if (!route) {
    throw new RouteError('conflict')
  }
  return route
}

export function routeCandidates(prefs: RoutePreferences, activeId?: string | null): DirectRoute[] {
  if (prefs.pinnedId) {
    return [findRoute(prefs, prefs.pinnedId)]
  }
  return activeId
    ? [...prefs.routes].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId))
    : prefs.routes
}
