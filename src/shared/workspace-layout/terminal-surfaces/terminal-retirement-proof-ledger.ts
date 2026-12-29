import type {
  RuntimeMobileSessionClosedTerminalSurface,
  RuntimeMobileSessionRetiredTerminalSurface
} from '../../remote-runtime/session-graph/runtime-session-contracts'
import { closeReasonAfter } from './closed-terminal-tab-tombstones'

/** Bound shared by the host's stored list and a client's retained copy of it. */
export const MAX_RETIRED_TERMINAL_SURFACE_PROOFS = 64

type SurfaceTab = { type: string; parentTabId?: string; leafId?: string }

const surfaceKey = (surface: { parentTabId: string; leafId: string }): string =>
  `${surface.parentTabId}\0${surface.leafId}`

export const closedSurfaceKey = (closed: RuntimeMobileSessionClosedTerminalSurface): string =>
  `${closed.parentTabId}\0${closed.reason}`

export const retirementProofKey = (proof: RuntimeMobileSessionRetiredTerminalSurface): string =>
  `${proof.parentTabId}\0${proof.leafId}\0${proof.terminal}`

/** A surface published again is no longer retired, whatever handle now occupies it. */
export function dropRetirementProofsForLiveSurfaces(
  retired: readonly RuntimeMobileSessionRetiredTerminalSurface[],
  tabs: readonly SurfaceTab[]
): RuntimeMobileSessionRetiredTerminalSurface[] {
  const live = new Set<string>()
  for (const tab of tabs) {
    if (tab.type === 'terminal' && tab.parentTabId !== undefined && tab.leafId !== undefined) {
      live.add(surfaceKey({ parentTabId: tab.parentTabId, leafId: tab.leafId }))
    }
  }
  return retired.filter((surface) => !live.has(surfaceKey(surface)))
}

/** A tab listed again is no longer closed. */
export function dropClosedSurfacesOfListedTabs(
  closed: readonly RuntimeMobileSessionClosedTerminalSurface[],
  tabs: readonly SurfaceTab[]
): RuntimeMobileSessionClosedTerminalSurface[] {
  const listed = new Set(tabs.flatMap((tab) => (tab.type === 'terminal' ? [tab.parentTabId] : [])))
  return closed.filter((surface) => !listed.has(surface.parentTabId))
}

/** Newest evidence wins per exact identity; the oldest identities fall off past the cap. */
function appendSurfaceEvidence<Evidence>(
  existing: readonly Evidence[] | undefined,
  added: readonly Evidence[],
  keyOf: (evidence: Evidence) => string
): Evidence[] {
  const next = new Map((existing ?? []).map((evidence) => [keyOf(evidence), evidence]))
  for (const evidence of added) {
    const key = keyOf(evidence)
    next.delete(key)
    next.set(key, evidence)
  }
  while (next.size > MAX_RETIRED_TERMINAL_SURFACE_PROOFS) {
    const oldest = next.keys().next().value
    if (typeof oldest !== 'string') {
      break
    }
    next.delete(oldest)
  }
  return [...next.values()]
}

export function appendRetiredTerminalSurfaceProofs(
  existing: readonly RuntimeMobileSessionRetiredTerminalSurface[] | undefined,
  retired: readonly RuntimeMobileSessionRetiredTerminalSurface[]
): RuntimeMobileSessionRetiredTerminalSurface[] {
  return appendSurfaceEvidence(existing, retired, retirementProofKey)
}

export function appendClosedTerminalSurfaces(
  existing: readonly RuntimeMobileSessionClosedTerminalSurface[] | undefined,
  closed: readonly RuntimeMobileSessionClosedTerminalSurface[]
): RuntimeMobileSessionClosedTerminalSurface[] {
  const recorded = new Map(existing?.map((surface) => [surface.parentTabId, surface]))
  const added = closed.map((surface) => {
    const reason = closeReasonAfter(recorded.get(surface.parentTabId), surface.reason)
    return reason === surface.reason ? surface : { ...surface, reason }
  })
  return appendSurfaceEvidence(existing, added, (surface) => surface.parentTabId)
}
