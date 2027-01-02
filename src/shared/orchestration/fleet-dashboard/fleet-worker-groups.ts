import { COORDINATOR_HOST_ID } from '../hosts/host-registry-contract'
import type { JoinedWorker } from '../worker-join/worker-join-contract'
import { POOL_MANAGER_LABEL } from '../worker-join/pool-on-demand-settings'
import type { FleetHost, FleetPool } from './fleet-dashboard-contract'

/** Machines are joined hosts and paired servers; pooled are pool members (Kubernetes pods). */
export type FleetWorkerKind = 'machine' | 'pooled'

export type FleetWorkerEntry = {
  host: FleetHost
  /** Set when the host joined with a link; carries its machine and the Remove action. */
  joined: JoinedWorker | null
  pool: string | null
}

/** One machine (several servers may share it) or one pool. */
export type FleetWorkerGroup = {
  key: string
  kind: FleetWorkerKind
  /** The machine's or the pool's name. */
  label: string
  entries: FleetWorkerEntry[]
  /** A pool's manager: it takes no work, so it is never one of the entries. */
  manager: FleetWorkerEntry | null
}

/** remote: paired servers that are remote hosts only (the worker fleet keeps placed work off them). */
export type FleetWorkerTree = {
  machines: FleetWorkerGroup[]
  pooled: FleetWorkerGroup[]
  remote: FleetWorkerEntry[]
}

function poolOf(
  host: FleetHost,
  joined: JoinedWorker | null,
  members: ReadonlyMap<string, string>
): string | null {
  return joined?.pool ?? members.get(host.environmentId) ?? host.labels?.pool ?? null
}

// A coordinator on another build may leave a row's optional parts out: never let one row throw.
function listOf<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? value : []
}

/** The host's name, or its id when a row leaves the name out. */
export function fleetHostName(host: Pick<FleetHost, 'name' | 'environmentId'>): string {
  return typeof host.name === 'string' && host.name !== '' ? host.name : host.environmentId
}

function appendTo(
  groups: Map<string, FleetWorkerGroup>,
  key: string,
  kind: FleetWorkerKind,
  label: string,
  entry: FleetWorkerEntry,
  asManager = false
): void {
  const group = groups.get(key) ?? { key, kind, label, entries: [], manager: null }
  if (!asManager) {
    groups.set(key, { ...group, entries: [...group.entries, entry] })
  } else if (group.manager === null || managerRank(entry) > managerRank(group.manager)) {
    groups.set(key, { ...group, manager: entry })
  }
}

// A replaced manager's row may linger until pruned: the connected one, else the live one, wins.
function managerRank(entry: FleetWorkerEntry): number {
  return entry.joined?.connected ? 2 : entry.host.leaseState === 'live' ? 1 : 0
}

const byLabel = (a: FleetWorkerGroup, b: FleetWorkerGroup): number =>
  String(a.label).localeCompare(String(b.label))

/** A coordinator's workers (every host but itself), grouped by machine or by pool; a pool's manager
 *  rides on its pool, never as a member; remote hosts only apart, without worker rows. */
export function groupFleetWorkers(
  hosts: readonly FleetHost[],
  pools: readonly FleetPool[],
  joined: readonly JoinedWorker[]
): FleetWorkerTree {
  const members = new Map<string, string>()
  for (const pool of listOf(pools)) {
    const name = pool?.pool?.name
    for (const member of listOf(pool?.members)) {
      if (name && member?.environmentId) {
        members.set(member.environmentId, name)
      }
    }
  }
  const joinedById = new Map(
    listOf(joined)
      .filter((w) => w?.state === 'joined' && typeof w.environmentId === 'string')
      .map((w) => [w.environmentId, w])
  )
  const rows = listOf(hosts).filter(
    (host): host is FleetHost => typeof host?.environmentId === 'string'
  )
  // A joined worker and a paired server on one box share a group: the joined one's machine key,
  // found by machine name, else the name itself.
  const keyByName = new Map<string, string>()
  for (const host of rows) {
    const join = joinedById.get(host.environmentId)
    const name = host.facts?.machineName
    if (join && name && !keyByName.has(name)) {
      keyByName.set(name, `key:${join.machineKey}`)
    }
  }
  const machines = new Map<string, FleetWorkerGroup>()
  const pooled = new Map<string, FleetWorkerGroup>()
  const remote: FleetWorkerEntry[] = []
  for (const host of rows) {
    if (host.environmentId === COORDINATOR_HOST_ID) {
      continue
    }
    const join = joinedById.get(host.environmentId) ?? null
    if (host.fleetRole === 'remote' && join === null) {
      remote.push({ host, joined: null, pool: null })
      continue
    }
    const managed = host.labels?.[POOL_MANAGER_LABEL] ?? null
    if (typeof managed === 'string' && managed !== '') {
      appendTo(
        pooled,
        `pool:${managed}`,
        'pooled',
        managed,
        { host, joined: join, pool: managed },
        true
      )
      continue
    }
    const pool = poolOf(host, join, members)
    const entry = { host, joined: join, pool }
    if (pool !== null) {
      appendTo(pooled, `pool:${pool}`, 'pooled', pool, entry)
      continue
    }
    const machine = host.facts?.machineName ?? null
    const key = join
      ? `key:${join.machineKey}`
      : machine
        ? (keyByName.get(machine) ?? `name:${machine}`)
        : host.environmentId
    appendTo(machines, key, 'machine', machine ?? fleetHostName(host), entry)
  }
  return {
    machines: [...machines.values()].sort(byLabel),
    pooled: [...pooled.values()].sort(byLabel),
    remote: [...remote].sort((a, b) => fleetHostName(a.host).localeCompare(fleetHostName(b.host)))
  }
}

/** Workers running across a group's hosts. */
export function fleetGroupLoad(group: FleetWorkerGroup): number {
  return group.entries.reduce((sum, entry) => sum + (entry.host.load ?? 0), 0)
}
