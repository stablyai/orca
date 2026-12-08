import { hostMatchesSelector, type HostSelector } from './host-selector'
import { placeOnHosts, type PlacementCandidate, type PlacementVerdict } from './host-placement'
import { explainPlacement, type PlacementExplanation } from './host-placement-explain'
import { addNeeds, type WorkNeeds } from './host-resources-contract'
import {
  defaultHostSettings,
  type HostLogin,
  type HostTrustTier,
  type WorkWeight
} from './host-registry-contract'
import {
  poolGrowthRefusal,
  sizeClassFor,
  type PoolBudget,
  type PoolHeadroom,
  type PoolMemberUse,
  type PoolSize
} from './host-pool-limits'
import { planAccounts, type PlanAccount } from './spread-accounts'
import { COORDINATOR_ACCOUNT_TIERS, LOGIN_REPORTING_AGENTS } from './host-agent-fit'

/** One piece of work to place. localityKey names the host list (with its locality) it reads. */
export type SpreadTask = {
  index: number
  weight: WorkWeight
  needs: WorkNeeds
  agent: string | null
  /** Every project key it counts under (a limit on any of them holds). */
  projectKeys: readonly string[]
  localityKey: string
  /** --account: an id, `selected`, or `spread` (balanced across accounts by the plan). */
  account?: string
}

/** A pool as the plan may grow it: its sizes and limits, and what its members use now. */
export type PlanPool = {
  name: string
  /** What its members may receive: only owner or restricted members run on this coordinator's accounts. */
  trust: HostTrustTier
  accepts: WorkWeight[]
  labels: Record<string, string>
  sizes?: Partial<Record<WorkWeight, PoolSize>>
  budget?: PoolBudget
  maxMembers: number
  memberMaxWorkers: number
  members: PoolMemberUse[]
  /** Members that count against maxMembers (every one not failed). */
  activeMembers: number
  /** Suspended members per size, which a start wakes before making one. */
  suspended: Partial<Record<WorkWeight, number>>
  headroom: PoolHeadroom | null
  /** Why it may not grow at all now (e.g. its quota could not be read). */
  growthBlocked?: string
}

export type SpreadInputs = {
  on: string
  selector: HostSelector
  /** The fleet as each locality sees it (same hosts, locality per the task's repo). */
  hostsByLocality: ReadonlyMap<string, readonly PlacementCandidate[]>
  pools: readonly PlanPool[]
  /** Per project with a limit: its max and the workers it runs or starts now. */
  projects: ReadonlyMap<string, { max: number; running: number }>
  coordinatorLogins: readonly HostLogin[] | null
  /** Saved accounts per agent, for tasks that name one or spread across them. */
  accounts: ReadonlyMap<string, readonly PlanAccount[]>
}

export type SpreadAssignment =
  | {
      index: number
      ok: true
      /** The host taken; null when a pool member is to be made or woken for it. */
      environmentId: string | null
      name: string
      /** What the start passes as --on, and the host it prefers (re-checked when it runs). */
      on: string
      prefer?: string
      account?: string
      explanation: PlacementExplanation
    }
  | { index: number; ok: false; reason: string; explanation: PlacementExplanation }

type Delta = { load: number; needs: WorkNeeds[] }

/** The task's agent runs on one of this coordinator's accounts (it names --account). */
function viaCoordinatorAccount(task: SpreadTask): boolean {
  return !!task.account && !!task.agent && LOGIN_REPORTING_AGENTS.includes(task.agent)
}

/** A host with this plan's earlier assignments counted on it, as they will be when they start. */
function withDelta(host: PlacementCandidate, delta: Delta | undefined): PlacementCandidate {
  if (!delta) {
    return host
  }
  const fit = host.fit
    ? { ...host.fit, commitments: delta.needs.reduce(addNeeds, host.fit.commitments) }
    : undefined
  return { ...host, load: host.load + delta.load, ...(fit ? { fit } : {}) }
}

/** A member of the pool as the registry would list it (for selector matching). */
function memberShape(pool: PlanPool, id: string, sizeClass: WorkWeight): PlacementCandidate {
  return {
    ...defaultHostSettings(id),
    hostClass: 'ephemeral',
    accepts: sizeClass === 'light' ? ['light'] : pool.accepts,
    labels: { ...pool.labels, pool: pool.name },
    maxWorkers: pool.memberMaxWorkers,
    trust: pool.trust,
    environmentId: id,
    name: `new ${pool.name} ${sizeClass} member`,
    facts: null,
    leaseState: null,
    load: 0,
    identityChangedAt: null,
    probeError: null,
    logins: null
  }
}

/** A pool member the plan would have to make, as a host: sized by its class, dearest of all. */
function virtualMember(
  pool: PlanPool,
  sizeClass: WorkWeight,
  size: PoolSize,
  n: number
): PlacementCandidate {
  return {
    ...memberShape(pool, `new:${pool.name}:${sizeClass}:${n}`, sizeClass),
    fit: {
      resources: {
        ramTotalMib: size.memoryMib,
        ramAvailableMib: size.memoryMib,
        cpuCount: Math.max(1, Math.ceil(size.cpu)),
        load1: 0,
        diskFreeMib: size.ephemeralMib,
        pnpmStore: false
      },
      reportedAt: null,
      dedicated: true,
      policy: { ramReserveMib: 0, diskFloorMib: 0, workerRamMib: null, workerCpu: null },
      commitments: {
        committedRamMib: 0,
        committedDiskMib: 0,
        committedCpu: 0,
        unseenRamMib: 0,
        unseenDiskMib: 0
      },
      unconfirmedStarts: 0,
      locality: 0,
      localityNote: null,
      costRank: 2
    }
  }
}

/** Grows one matching pool for the task on paper, or says why none can. */
function growOnPaper(
  task: SpreadTask,
  inputs: SpreadInputs,
  pools: Map<string, PlanPool>,
  made: PlacementCandidate[]
): { host: PlacementCandidate; pool: PlanPool } | { reason: string } {
  const reasons: string[] = []
  for (const pool of pools.values()) {
    if (
      !pool.sizes ||
      !hostMatchesSelector(memberShape(pool, 'new', task.weight), inputs.selector)
    ) {
      continue
    }
    if (!pool.accepts.includes(task.weight)) {
      continue
    }
    if (pool.growthBlocked) {
      reasons.push(pool.growthBlocked)
      continue
    }
    if (viaCoordinatorAccount(task) && !COORDINATOR_ACCOUNT_TIERS.includes(pool.trust)) {
      reasons.push(
        `pool ${pool.name}'s members may not run agents on this coordinator's accounts (trust ${pool.trust})`
      )
      continue
    }
    const sizeClass = sizeClassFor(pool.sizes, task.weight, task.needs)
    if (!sizeClass) {
      reasons.push(`pool ${pool.name} has no size for this work`)
      continue
    }
    const waking = (pool.suspended[sizeClass] ?? 0) > 0
    if (!waking && pool.activeMembers >= pool.maxMembers) {
      reasons.push(`pool ${pool.name} is at ${pool.maxMembers} members`)
      continue
    }
    const blocked = poolGrowthRefusal(pool, sizeClass, pool.members, pool.headroom, waking)
    if (blocked) {
      reasons.push(blocked)
      continue
    }
    const size = pool.sizes[sizeClass]
    if (!size) {
      continue
    }
    const left = (n: number | null, used: number) => (n === null ? null : n - used)
    pools.set(pool.name, {
      ...pool,
      members: [...pool.members, { sizeClass, running: true }],
      activeMembers: pool.activeMembers + (waking ? 0 : 1),
      suspended: {
        ...pool.suspended,
        [sizeClass]: (pool.suspended[sizeClass] ?? 0) - (waking ? 1 : 0)
      },
      headroom: pool.headroom && {
        cpu: left(pool.headroom.cpu, size.cpu),
        memoryMib: left(pool.headroom.memoryMib, size.memoryMib),
        ephemeralMib: left(pool.headroom.ephemeralMib, size.ephemeralMib),
        pods: left(pool.headroom.pods, 1),
        volumes: left(pool.headroom.volumes, waking ? 0 : 1)
      }
    })
    return { host: virtualMember(pool, sizeClass, size, made.length), pool }
  }
  return { reason: reasons.length > 0 ? reasons.join('; ') : 'no pool matches to grow' }
}

function refused(task: SpreadTask, on: string, reason: string, verdict?: PlacementVerdict) {
  const explanation = verdict
    ? explainPlacement(on, task.needs, verdict, null)
    : { on, needs: task.needs, chosen: null, others: [] }
  return { index: task.index, ok: false as const, reason, explanation }
}

/**
 * Plans where each task goes, without starting anything (arch §8.5/8.9): biggest needs first, each
 * on the best host by the one placement score with this plan's earlier picks counted on it, never
 * overcommitting RAM; when no running host fits, a matching pool grows on paper within its limits
 * (counted once per member); per-project maxima and account limits refuse with their numbers.
 * The same function backs --explain and the starts, which re-check each pick when they run.
 */
export function planSpread(tasks: readonly SpreadTask[], inputs: SpreadInputs): SpreadAssignment[] {
  const deltas = new Map<string, Delta>()
  const pools = new Map(inputs.pools.map((p) => [p.name, p]))
  const made: PlacementCandidate[] = []
  const projectRunning = new Map([...inputs.projects].map(([k, v]) => [k, v.running]))
  const accounts = planAccounts(tasks, inputs.accounts)
  const order = tasks.toSorted((a, b) => b.needs.ramMib - a.needs.ramMib || a.index - b.index)
  const results: SpreadAssignment[] = []
  for (const task of order) {
    const account = accounts.get(task.index)
    if (account && !account.ok) {
      results.push(refused(task, inputs.on, account.reason))
      continue
    }
    const atLimit = task.projectKeys.find((key) => {
      const limit = inputs.projects.get(key)
      return limit !== undefined && (projectRunning.get(key) ?? 0) >= limit.max
    })
    const limit = atLimit === undefined ? undefined : inputs.projects.get(atLimit)
    if (atLimit !== undefined && limit) {
      const now = projectRunning.get(atLimit) ?? 0
      results.push(
        refused(
          task,
          inputs.on,
          `project max: ${now} of ${limit.max} workers of ${atLimit} running or planned`
        )
      )
      continue
    }
    const hosts = [...(inputs.hostsByLocality.get(task.localityKey) ?? []), ...made].map((h) =>
      withDelta(h, deltas.get(h.environmentId))
    )
    const request = {
      selector: inputs.selector,
      viaCoordinatorAccount:
        !!task.account && !!task.agent && LOGIN_REPORTING_AGENTS.includes(task.agent),
      weight: task.weight,
      needs: task.needs,
      agent: task.agent,
      coordinatorLogins: inputs.coordinatorLogins
    }
    const verdict = placeOnHosts(hosts, request)
    let chosen = verdict.ok ? verdict.ordered[0] : undefined
    let grownPool: PlanPool | undefined
    if (!chosen) {
      const grown = growOnPaper(task, inputs, pools, made)
      if ('reason' in grown) {
        const why = verdict.ok
          ? grown.reason
          : `${verdict.reason} ${grown.reason.charAt(0).toUpperCase()}${grown.reason.slice(1)}.`
        results.push(refused(task, inputs.on, why, verdict))
        continue
      }
      made.push(grown.host)
      chosen = grown.host
      grownPool = grown.pool
    }
    deltas.set(chosen.environmentId, {
      load: (deltas.get(chosen.environmentId)?.load ?? 0) + 1,
      needs: [...(deltas.get(chosen.environmentId)?.needs ?? []), task.needs]
    })
    for (const key of task.projectKeys) {
      projectRunning.set(key, (projectRunning.get(key) ?? 0) + 1)
    }
    const isNew = chosen.environmentId.startsWith('new:')
    const explanation = grownPool
      ? {
          ...explainPlacement(inputs.on, task.needs, verdict, null),
          chosen: {
            environmentId: chosen.environmentId,
            name: chosen.name,
            why: `no running host fits; pool ${grownPool.name} has room for it`
          }
        }
      : explainPlacement(inputs.on, task.needs, verdict, chosen.environmentId)
    results.push({
      index: task.index,
      ok: true,
      environmentId: isNew ? null : chosen.environmentId,
      name: chosen.name,
      on: isNew ? `pool=${chosen.labels.pool}` : inputs.on,
      ...(isNew ? {} : { prefer: chosen.environmentId }),
      ...(account?.ok && account.accountId ? { account: account.accountId } : {}),
      explanation
    })
  }
  return results.toSorted((a, b) => a.index - b.index)
}
