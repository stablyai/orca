import {
  COORDINATOR_HOST_ID,
  effectiveMaxWorkers,
  type HostLogin,
  type WorkWeight
} from './host-registry-contract'
import { formatHostSelector, hostMatchesSelector, type HostSelector } from './host-selector'
import { agentRefusal, COORDINATOR_ACCOUNT_TIERS, type HostWithLogins } from './host-agent-fit'
import type { WorkNeeds } from './host-resources-contract'
import { capabilityRefusal, fleetRoleRefusal } from './host-fleet-role-contract'
import {
  fitSummary,
  hostUtilization,
  resourceRefusal,
  unmeteredRefusal,
  workerCountRefusal,
  type HostFit
} from './host-resource-fit'

/** A host as placement sees it: its registry view, its logins, and whether it answered just now. */
export type PlacementCandidate = HostWithLogins & {
  /** Why the host could not be asked about itself now; null when it answered or was not asked. */
  probeError: string | null
  /** Resources, commitments, locality and cost; absent where placement checks workers only. */
  fit?: HostFit
  /** An on-demand pod its pool is removing or cleaning: it takes nothing new. */
  closing?: boolean
  /** A pod of a pool with a heavy size: whether it is that large (heavy work goes only there). */
  heavyPod?: boolean | 'unknown'
}

export type PlacementRequest = {
  selector: HostSelector
  weight: WorkWeight
  /** What the work is expected to use; resources are not checked without it. */
  needs?: WorkNeeds
  /** Resource reports older than this (ms since epoch) are not fitted against. */
  reportsNotBefore?: number
  /** Hosts never to use, e.g. the one a lost worker ran on. */
  exclude?: readonly string[]
  /** The agent the work runs, when it runs one. */
  agent?: string | null
  /** This coordinator's own logins; null when unknown. */
  coordinatorLogins?: readonly HostLogin[] | null
  /** The agent runs on one of this coordinator's accounts (--account): only hosts whose trust lets
   *  them use those accounts qualify, and they need no login of their own. */
  viaCoordinatorAccount?: boolean
  /** The coordinator's gateway serves its selected account: a host whose trust lets it use
   *  coordinator accounts needs no login of its own, as when it is named. */
  gatewayLends?: boolean
}

/** One host the selector matched: why it was refused, or (when it fits) why it fits. */
export type PlacementConsidered = {
  environmentId: string
  name: string
  refusal: string | null
  summary: string
}

export type PlacementVerdict =
  | { ok: true; ordered: PlacementCandidate[]; considered: PlacementConsidered[] }
  /** roomOnly: some matching host was refused only for lack of room, which may come back. */
  | { ok: false; reason: string; considered: PlacementConsidered[]; roomOnly?: boolean }

/**
 * Why the host has no room for this work now (its worker limit or runaway ceiling, a stale report,
 * its worker budget, RAM, disk or CPU), or null when it has. Room may come back as work ends, so a start may wait for it.
 * Applies to named hosts as much as to selectors.
 */
export function roomRefusal(
  host: PlacementCandidate,
  request: Pick<PlacementRequest, 'needs' | 'reportsNotBefore'>
): string | null {
  const count = workerCountRefusal(host)
  if (count) {
    return `is full (${count})`
  }
  if (!request.needs || !host.fit) {
    return null
  }
  const reportedAt = host.fit.reportedAt ? Date.parse(host.fit.reportedAt) : null
  if (
    host.fit.resources &&
    request.reportsNotBefore !== undefined &&
    (reportedAt === null || reportedAt < request.reportsNotBefore)
  ) {
    const age =
      reportedAt === null ? 'never' : `${Math.round((Date.now() - reportedAt) / 1000)} s ago`
    return `has no fresh resources report (last ${age})`
  }
  return resourceRefusal(host.fit, request.needs)
}

/** Why the host cannot take this work, or null when it can; room: only for lack of room now. */
function refusal(
  host: PlacementCandidate,
  request: PlacementRequest,
  all: readonly PlacementCandidate[]
): { why: string; room: boolean } | null {
  if (host.leaseState !== null && host.leaseState !== 'live') {
    return { why: `is ${host.leaseState}`, room: false }
  }
  if (host.draining) {
    return { why: 'is draining', room: false }
  }
  if (host.closing) {
    // A cleaned pod takes work again, and a removed one makes room for a new pod.
    return { why: 'is an on-demand pod being removed or cleaned', room: true }
  }
  // Pool members take their pool's trust and its work; any other host waits for a person's approval.
  if (
    host.trust === 'none' &&
    host.hostClass !== 'ephemeral' &&
    host.environmentId !== COORDINATOR_HOST_ID
  ) {
    return { why: 'is at trust none (not approved for work)', room: false }
  }
  const role = fleetRoleRefusal(host) ?? unmeteredRefusal(host, host.fit)
  if (role) {
    return { why: role, room: false }
  }
  if (host.probeError !== null) {
    return { why: `did not answer (${host.probeError})`, room: false }
  }
  const capability = capabilityRefusal(host, request.needs?.capabilities)
  if (capability) {
    return { why: capability, room: false }
  }
  if (!host.accepts.includes(request.weight)) {
    const why =
      host.environmentId === COORDINATOR_HOST_ID
        ? `is the coordinator and accepts ${host.accepts.join('/') || 'no'} work only`
        : `does not accept ${request.weight} work`
    return { why, room: false }
  }
  if (request.weight === 'heavy' && host.heavyPod === false) {
    return { why: 'is smaller than the heavy pod size of its pool', room: false }
  }
  // Agent before room: a full host that can never run the agent must not make a start queue.
  const agent = request.agent
    ? agentRefusal(
        host,
        request.agent,
        all,
        request.coordinatorLogins ?? null,
        request.viaCoordinatorAccount === true ||
          (request.gatewayLends === true && COORDINATOR_ACCOUNT_TIERS.includes(host.trust))
      )
    : null
  if (agent) {
    return { why: agent, room: false }
  }
  if (request.weight === 'heavy' && host.heavyPod === 'unknown') {
    // Its pool manager has not reported its size yet (e.g. just after a restart): a start may wait.
    return { why: 'waits for its pool manager to report its pod size', room: true }
  }
  const noRoom = roomRefusal(host, request)
  return noRoom ? { why: noRoom, room: true } : null
}

function utilization(host: PlacementCandidate): number {
  return hostUtilization(host.load, effectiveMaxWorkers(host), host.fit)
}

/**
 * Arch §8.9 score, in order: the work's repo or caches there, then the idlest (busiest of
 * workers, CPU and RAM), then fixed hosts before elastic ones; on a tie, fewer workers, work kept
 * off the coordinator, then by name for a stable order.
 */
export function compareCandidates(a: PlacementCandidate, b: PlacementCandidate): number {
  const aCoordinator = a.environmentId === COORDINATOR_HOST_ID ? 1 : 0
  const bCoordinator = b.environmentId === COORDINATOR_HOST_ID ? 1 : 0
  return (
    (b.fit?.locality ?? 0) - (a.fit?.locality ?? 0) ||
    utilization(a) - utilization(b) ||
    (a.fit?.costRank ?? 0) - (b.fit?.costRank ?? 0) ||
    a.load - b.load ||
    aCoordinator - bCoordinator ||
    a.name.localeCompare(b.name)
  )
}

/** Why a fitting host ranked below the chosen one, for the explanation table. */
export function rankedBelowReason(chosen: PlacementCandidate, other: PlacementCandidate): string {
  if ((other.fit?.locality ?? 0) < (chosen.fit?.locality ?? 0)) {
    return `${chosen.name} has the work's repo or caches`
  }
  const busier = utilization(other) - utilization(chosen)
  if (busier > 0) {
    return `busier than ${chosen.name} (${Math.round(utilization(other) * 100)}% vs ${Math.round(utilization(chosen) * 100)}%)`
  }
  if ((other.fit?.costRank ?? 0) > (chosen.fit?.costRank ?? 0)) {
    return `dearer (${other.fit?.costRank === 2 ? 'a pool would make it' : 'elastic'}), ${chosen.name} fits`
  }
  return other.environmentId === COORDINATOR_HOST_ID
    ? 'work is kept off the coordinator when another host fits'
    : `ranked after ${chosen.name}`
}

/**
 * Filter, then score (arch §5.5, §8.9). Never places on a host whose lease is anything but live or
 * that lacks room for the work's needs, and fails fast with each matching host's reason instead of
 * queueing on a dead or sleeping one.
 */
export function placeOnHosts(
  hosts: readonly PlacementCandidate[],
  request: PlacementRequest
): PlacementVerdict {
  const matching = hosts.filter(
    (host) =>
      hostMatchesSelector(host, request.selector) &&
      !(request.exclude ?? []).includes(host.environmentId)
  )
  const wanted = formatHostSelector(request.selector)
  if (matching.length === 0) {
    return { ok: false, reason: `No host matches --on ${wanted}.`, considered: [] }
  }
  const considered: PlacementConsidered[] = []
  const reasons: string[] = []
  const eligible: PlacementCandidate[] = []
  let roomOnly = false
  for (const host of matching) {
    const refused = refusal(host, request, hosts)
    considered.push({
      environmentId: host.environmentId,
      name: host.name,
      refusal: refused?.why ?? null,
      summary: fitSummary(host.fit, request.needs, host.load, effectiveMaxWorkers(host))
    })
    if (refused === null) {
      eligible.push(host)
    } else {
      // A full host may free up even when others refuse for good (the coordinator takes no heavy work).
      roomOnly ||= refused.room
      reasons.push(`${host.name} ${refused.why}`)
    }
  }
  if (eligible.length === 0) {
    return {
      ok: false,
      reason: `No host can take ${request.weight} ${request.agent ? `${request.agent} ` : ''}work for --on ${wanted}: ${reasons.join('; ')}.`,
      considered,
      roomOnly
    }
  }
  return { ok: true, ordered: eligible.toSorted(compareCandidates), considered }
}
