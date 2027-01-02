import {
  formatMib,
  hostDiskFloorMib,
  hostRamReserveMib,
  type HostCommitments,
  type HostResourcePolicy,
  type HostRoom,
  type HostResources,
  type WorkNeeds
} from './host-resources-contract'
import {
  effectiveMaxWorkers,
  UNLIMITED_WORKERS_CEILING,
  type RegisteredHost
} from './host-registry-contract'

/** Fixed hosts first, then running elastic members, then members a pool would have to make. */
export type HostCostRank = 0 | 1 | 2

/** What placement knows about a host beyond its registry row (arch §8.9 inputs). */
export type HostFit = {
  /** Null for a host that reports none (an older Orca): only its worker cap limits it. */
  resources: HostResources | null
  /** When the host last reported them. */
  reportedAt: string | null
  /** A pool member sized for its work (memory limit = request): no reserve and no live-free
   *  check, only what its work declared against its size. */
  dedicated?: boolean
  /** A pool member or pod: its CPU is fitted by its work's requests, as its load average is the
   *  node's. */
  cpuByRequests?: boolean
  policy: HostResourcePolicy
  commitments: HostCommitments
  /** Starts sent there that have not answered yet; their needs are in the commitments. */
  unconfirmedStarts: number
  /** 2: the work's repo is checked out there; 1: a warm cache or the project's other work; 0: none. */
  locality: number
  localityNote: string | null
  costRank: HostCostRank
}

/** RAM the owner's worker budget still allows there; null without a budget. */
function budgetLeftMib(fit: HostFit): number | null {
  const budget = fit.policy.workerRamMib
  return budget === null ? null : budget - fit.commitments.committedRamMib
}

/** RAM the machine itself can still give, after its reserve and every start not yet in its report. */
function machineLeftMib(fit: HostFit): number | null {
  const r = fit.resources
  if (!r) {
    return null
  }
  if (fit.dedicated) {
    return r.ramTotalMib - fit.commitments.committedRamMib
  }
  const reserve = hostRamReserveMib(r.ramTotalMib, fit.policy)
  // Declared needs (requests) never exceed the machine; measured free RAM covers work by others.
  const byCommitments = r.ramTotalMib - reserve - fit.commitments.committedRamMib
  const byReport = r.ramAvailableMib - reserve - fit.commitments.unseenRamMib
  return Math.min(byCommitments, byReport)
}

/** RAM a new start may still take there: the tighter of the worker budget and the machine. */
export function ramLeftMib(fit: HostFit): number | null {
  const parts = [budgetLeftMib(fit), machineLeftMib(fit)].filter((n): n is number => n !== null)
  return parts.length > 0 ? Math.min(...parts) : null
}

/** Load may run this far over a host's CPUs before it counts as overloaded: agents mostly wait. */
export const CPU_OVERLOAD_FACTOR = 1.25

/**
 * Why the CPUs cannot take these needs. A pool member or pod is measured by the requests of its own
 * work against its CPUs (inside a container the load average is the node's); any other host by its
 * live load plus starts it does not show yet. One that is idle or under half its CPUs always takes
 * the next start, so work larger than a small host still runs there, alone.
 */
function cpuRefusal(fit: HostFit, needs: WorkNeeds): string | null {
  const r = fit.resources
  if (!r || r.cpuCount <= 0) {
    return null
  }
  if (fit.cpuByRequests) {
    const used = fit.commitments.committedCpu
    return used > 0 && used + needs.cpu > r.cpuCount
      ? `member CPU: ${used} of ${r.cpuCount} CPUs requested by its workers, ${needs.cpu} needed`
      : null
  }
  if (r.load1 === null) {
    return null
  }
  const load = r.load1 + fit.commitments.unseenCpu
  return load > r.cpuCount / 2 && load + needs.cpu > r.cpuCount * CPU_OVERLOAD_FACTOR
    ? `host CPU: load ${load.toFixed(1)}/${r.cpuCount} CPUs, ${needs.cpu} needed`
    : null
}

function diskLeftMib(fit: HostFit): number | null {
  const free = fit.resources?.diskFreeMib
  if (free === null || free === undefined) {
    return null
  }
  if (fit.dedicated) {
    return free - fit.commitments.unseenDiskMib
  }
  return free - hostDiskFloorMib(fit.policy) - fit.commitments.unseenDiskMib
}

/** Why this host has no room for these needs, or null when it has (or cannot tell). The limit
 *  that blocks is named: the owner's worker budget, or the machine's RAM, disk or CPU. */
export function resourceRefusal(fit: HostFit, needs: WorkNeeds): string | null {
  const { workerRamMib, workerCpu } = fit.policy
  const budget = budgetLeftMib(fit)
  if (workerRamMib !== null && budget !== null && needs.ramMib > budget) {
    return `host budget: ${formatMib(fit.commitments.committedRamMib)} of ${formatMib(workerRamMib)} used by workers, ${formatMib(needs.ramMib)} needed`
  }
  if (workerCpu !== null && fit.commitments.committedCpu + needs.cpu > workerCpu) {
    return `host budget: ${fit.commitments.committedCpu} of ${workerCpu} CPUs used by workers, ${needs.cpu} needed`
  }
  const ram = machineLeftMib(fit)
  if (ram !== null && needs.ramMib > ram) {
    return `host RAM: ${formatMib(Math.max(0, ram))} to give, ${formatMib(needs.ramMib)} needed`
  }
  const disk = diskLeftMib(fit)
  if (disk !== null && needs.diskMib > disk) {
    return `host disk: ${formatMib(Math.max(0, disk))} to give, ${formatMib(needs.diskMib)} needed`
  }
  return cpuRefusal(fit, needs)
}

/** Why this host takes no new start with these needs now: its agent limit, or the resource that
 *  is short (work running there is never stopped for it). null: it has room, or cannot tell. */
export function hostFullReason(
  host: Pick<RegisteredHost, 'maxWorkers' | 'load'>,
  fit: HostFit,
  needs: WorkNeeds
): string | null {
  return workerCountRefusal(host) ?? unmeteredRefusal(host, fit) ?? resourceRefusal(fit, needs)
}

/** With no worker limit, a host that reports no resources (an older Orca) has nothing to fit
 *  against: it takes no work until the owner sets a limit. */
export function unmeteredRefusal(
  host: Pick<RegisteredHost, 'maxWorkers'>,
  fit: HostFit | undefined
): string | null {
  return effectiveMaxWorkers(host) === null && fit && !fit.resources
    ? 'reports no resources and has no worker limit: set a limit to place work there by count'
    : null
}

/** Why the host takes no more workers by count: the owner's limit when one is set, else the
 *  runaway ceiling. */
export function workerCountRefusal(
  host: Pick<RegisteredHost, 'maxWorkers' | 'load'>
): string | null {
  const cap = effectiveMaxWorkers(host)
  if (cap !== null) {
    return host.load >= cap ? `worker limit: ${host.load} of ${cap} running` : null
  }
  if (host.load >= UNLIMITED_WORKERS_CEILING) {
    return `runaway ceiling: ${host.load} running with no worker limit (set a limit to go above ${UNLIMITED_WORKERS_CEILING})`
  }
  return null
}

/** What host-list shows for the host's room. */
export function hostRoom(fit: HostFit): HostRoom {
  return {
    ramReserveMib: fit.resources ? hostRamReserveMib(fit.resources.ramTotalMib, fit.policy) : null,
    diskFloorMib: hostDiskFloorMib(fit.policy),
    policy: fit.policy,
    committedRamMib: fit.commitments.committedRamMib,
    committedCpu: fit.commitments.committedCpu,
    unconfirmedStarts: fit.unconfirmedStarts,
    ramLeftMib: ramLeftMib(fit)
  }
}

/** How busy the host is, 0 idle to 1 full, by its busiest dimension (workers, CPU, RAM). */
export function hostUtilization(
  load: number,
  cap: number | null,
  fit: HostFit | undefined
): number {
  const parts = [cap ? load / cap : 0]
  const r = fit?.resources
  if (r && r.cpuCount > 0 && r.load1 !== null) {
    parts.push(r.load1 / r.cpuCount)
  }
  if (fit && r && r.ramTotalMib > 0) {
    const left = ramLeftMib(fit) ?? r.ramTotalMib
    parts.push(1 - Math.max(0, left) / r.ramTotalMib)
  }
  return Math.min(1, Math.max(...parts))
}

/** One line on why the host fits: "repo present, 6.2 GiB to give ≥ 4.0 GiB, load 0.3/8 CPUs, 1/2 workers". */
export function fitSummary(
  fit: HostFit | undefined,
  needs: WorkNeeds | undefined,
  load: number,
  cap: number | null
): string {
  const parts: string[] = []
  if (fit?.localityNote) {
    parts.push(fit.localityNote)
  }
  const ram = fit ? ramLeftMib(fit) : null
  if (ram !== null && needs) {
    parts.push(`${formatMib(ram)} RAM to give ≥ ${formatMib(needs.ramMib)} needed`)
  } else if (!fit?.resources) {
    parts.push('reports no resources (older Orca)')
  }
  const budget = fit ? fit.policy.workerRamMib : null
  if (fit && budget !== null) {
    parts.push(
      `workers ${formatMib(fit.commitments.committedRamMib)} of ${formatMib(budget)} budget`
    )
  }
  const r = fit?.resources
  if (r && r.load1 !== null) {
    parts.push(`load ${r.load1.toFixed(1)}/${r.cpuCount} CPUs`)
  }
  parts.push(cap === null ? `${load} running, no worker limit` : `${load}/${cap} workers`)
  if (fit && fit.costRank > 0) {
    parts.push(fit.costRank === 1 ? 'elastic member' : 'new pool member')
  }
  return parts.join(', ')
}
