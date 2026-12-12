import type { RouteAttempt, RouteSelection } from './route-dial'
import { normalizeDirectAddress } from './direct-route-address'
import {
  findRoute,
  routeCandidates,
  MAX_HIDDEN_ROUTES,
  MAX_ROUTES,
  RouteError,
  type RouteEdit,
  type RouteNotice,
  type RoutePreferences
} from './route-preferences'

export type RouteChange = {
  prefs: RoutePreferences
  paired: string
  /** Authenticate this route before saving. A failed edit leaves the current session untouched. */
  verifyId?: string
  switchActive?: boolean
}

export function editDirectRoutes(
  current: RoutePreferences,
  paired: string,
  edit: RouteEdit,
  activeId: string | null,
  replacementId?: string
): RouteChange {
  const prefs = { ...current, revision: current.revision + 1 }
  const change: RouteChange = { prefs, paired }
  switch (edit.kind) {
    case 'restore':
      prefs.hiddenKeys = []
      return change
    case 'reorder':
      if (edit.ids.length !== prefs.routes.length || new Set(edit.ids).size !== edit.ids.length) {
        throw new RouteError('conflict')
      }
      prefs.routes = edit.ids.map((id) => findRoute(current, id))
      prefs.orderEdited = true
      return change
    case 'pin':
      if (edit.id) {
        findRoute(current, edit.id)
        change.verifyId = edit.id
        change.switchActive = true
      }
      prefs.pinnedId = edit.id
      return change
    case 'save':
    case 'remove':
      break
  }

  const old = edit.id ? findRoute(current, edit.id) : null
  const oldKey = old ? (old.url ?? normalizeDirectAddress(paired)) : null
  if (edit.kind === 'save') {
    const url = normalizeDirectAddress(edit.address, paired)
    if (!url) {
      throw new RouteError('invalid')
    }
    if (url === oldKey) {
      return { prefs: current, paired }
    }
    if (url.startsWith('ws:') && /^wss:/i.test(paired) && !edit.allowInsecure) {
      throw new RouteError('insecure')
    }
    if (
      prefs.routes.some(
        (r) => r.id !== edit.id && (r.url ?? normalizeDirectAddress(paired)) === url
      )
    ) {
      throw new RouteError('duplicate')
    }
    if (!old && prefs.routes.length === MAX_ROUTES) {
      const automatic = prefs.routes.findLast(
        (r) => r.url && r.source === 'learned' && r.id !== activeId && r.id !== prefs.pinnedId
      )
      if (!automatic) {
        throw new RouteError('limit')
      }
      prefs.routes = prefs.routes.filter((r) => r !== automatic)
    }
    prefs.hiddenKeys = prefs.hiddenKeys.filter((k) => k !== url)
    if (old) {
      const replacesPairing = !old.url
      prefs.routes = prefs.routes.map((r) =>
        r !== old ? r : { id: old.id, source: 'manual', url: replacesPairing ? undefined : url }
      )
      if (replacesPairing) {
        change.paired = url
      }
      if (activeId === old.id || current.pinnedId === old.id || replacesPairing) {
        change.verifyId = old.id
        change.switchActive = activeId === old.id || current.pinnedId === old.id
      }
    } else {
      prefs.routes = [...prefs.routes, { id: `r${prefs.revision}-0`, source: 'manual', url }]
    }
    prefs.orderEdited = true
  } else {
    if (prefs.routes.length === 1) {
      throw new RouteError('last')
    }
    prefs.routes = prefs.routes.filter((r) => r !== old)
    if (prefs.pinnedId === edit.id) {
      prefs.pinnedId = null
    }
    const replacement =
      prefs.routes.find((r) => r.id === (prefs.pinnedId ?? replacementId ?? activeId)) ??
      prefs.routes[0]!
    if (!old?.url) {
      change.paired = replacement.url!
      prefs.routes = prefs.routes.map((r) => (r === replacement ? { ...r, url: undefined } : r))
      change.verifyId = replacement.id
    }
    if (activeId === edit.id || current.pinnedId === edit.id) {
      change.verifyId = replacement.id
      change.switchActive = true
    }
  }
  if (oldKey && (old?.source !== 'manual' || old.reported) && !prefs.hiddenKeys.includes(oldKey)) {
    prefs.hiddenKeys = [...prefs.hiddenKeys, oldKey].slice(-MAX_HIDDEN_ROUTES)
  }
  return change
}

/** A verified socket can drop during the disk write. Roll back using a fresh revision. */
async function saveVerifiedChange(
  previous: RouteChange,
  next: RouteChange,
  save: (prefs: RoutePreferences, paired: string) => Promise<void>,
  activate: () => Promise<unknown>
): Promise<RouteNotice | undefined> {
  await save(next.prefs, next.paired)
  if (next.switchActive) {
    try {
      await activate()
    } catch (error) {
      try {
        await save({ ...previous.prefs, revision: next.prefs.revision + 1 }, previous.paired)
      } catch (rollbackError) {
        if (rollbackError instanceof RouteError && rollbackError.problem === 'conflict') {
          throw rollbackError
        }
        return 'switchPending'
      }
      throw error
    }
  }
  return undefined
}

export async function commitRouteChange<T>(options: {
  previous: RouteChange
  change: RouteChange
  edit: RouteEdit
  active: string | null
  selection: RouteSelection<T>
  save: (prefs: RoutePreferences, paired: string) => Promise<void>
  activate: (attempt: RouteAttempt<T>, signal: AbortSignal) => Promise<T>
}): Promise<RouteNotice | undefined> {
  const { previous, change, edit, active, selection, save, activate } = options
  if (!change.verifyId) {
    await save(change.prefs, change.paired)
    return undefined
  }
  const replacing = edit.kind === 'remove'
  const candidates = replacing
    ? routeCandidates(change.prefs)
        .map((r) => findRoute(previous.prefs, r.id))
        .sort((a, b) => Number(b.id === change.verifyId) - Number(a.id === change.verifyId))
    : [findRoute(change.prefs, change.verifyId)]
  return selection.run(
    replacing ? previous.paired : change.paired,
    candidates,
    true,
    (attempt, signal) => {
      const next = replacing
        ? editDirectRoutes(previous.prefs, previous.paired, edit, active, attempt.id)
        : change
      return saveVerifiedChange(previous, next, save, () => activate(attempt, signal))
    }
  )
}
