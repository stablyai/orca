import { COORDINATOR_HOST_ID } from '../hosts/host-registry-contract'
import type { JoinedWorker } from '../worker-join/worker-join-contract'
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
  return joined?.pool ?? members.get(host.environmentId) ?? host.labels.pool ?? null
}

function appendTo(
  groups: Map<string, FleetWorkerGroup>,
  key: string,
  kind: FleetWorkerKind,
  label: string,
  entry: FleetWorkerEntry
): void {
  const group = groups.get(key)
  groups.set(
    key,
    group
      ? { ...group, entries: [...group.entries, entry] }
      : { key, kind, label, entries: [entry] }
  )
}

const byLabel = (a: FleetWorkerGroup, b: FleetWorkerGroup): number => a.label.localeCompare(b.label)

/** A coordinator's workers (every host but itself), grouped by machine or by pool; remote hosts
 *  only apart, without worker rows. */
export function groupFleetWorkers(
  hosts: readonly FleetHost[],
  pools: readonly FleetPool[],
  joined: readonly JoinedWorker[]
): FleetWorkerTree {
  const members = new Map<string, string>()
  for (const pool of pools) {
    for (const member of pool.members) {
      if (member.environmentId) {
        members.set(member.environmentId, pool.pool.name)
      }
    }
  }
  const joinedById = new Map(
    joined.filter((w) => w.state === 'joined').map((w) => [w.environmentId, w])
  )
  // A joined worker and a paired server on one box share a group: the joined one's machine key,
  // found by machine name, else the name itself.
  const keyByName = new Map<string, string>()
  for (const host of hosts) {
    const join = joinedById.get(host.environmentId)
    const name = host.facts?.machineName
    if (join && name && !keyByName.has(name)) {
      keyByName.set(name, `key:${join.machineKey}`)
    }
  }
  const machines = new Map<string, FleetWorkerGroup>()
  const pooled = new Map<string, FleetWorkerGroup>()
  const remote: FleetWorkerEntry[] = []
  for (const host of hosts) {
    if (host.environmentId === COORDINATOR_HOST_ID) {
      continue
    }
    const join = joinedById.get(host.environmentId) ?? null
    if (host.fleetRole === 'remote' && join === null) {
      remote.push({ host, joined: null, pool: null })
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
    appendTo(machines, key, 'machine', machine ?? host.name, entry)
  }
  return {
    machines: [...machines.values()].sort(byLabel),
    pooled: [...pooled.values()].sort(byLabel),
    remote: remote.toSorted((a, b) => a.host.name.localeCompare(b.host.name))
  }
}

/** Workers running across a group's hosts. */
export function fleetGroupLoad(group: FleetWorkerGroup): number {
  return group.entries.reduce((sum, entry) => sum + entry.host.load, 0)
}
