import type { HostClass, HostTrustTier } from '../orchestration/hosts/host-registry-contract'
import { parseRemoteRuntimePtyId } from '../remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../remote-runtime/ssh/ssh-pty-id'
import {
  isOwnedSshTargetId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from './execution-host'

/** Where a terminal or chat runs, as people tell hosts apart: this machine, the fleet's
 *  coordinator, a paired server, a VM, a pool's pod, or a plain SSH host. */
export const HOST_RUN_LOCATION_KINDS = [
  'local',
  'coordinator',
  'paired',
  'vm',
  'pod',
  'ssh'
] as const
export type HostRunLocationKind = (typeof HOST_RUN_LOCATION_KINDS)[number]

export type HostRunLocation = {
  hostId: ExecutionHostId
  name: string
  kind: HostRunLocationKind
  /** The pool a pod (or pooled VM) belongs to; null when none or unknown. */
  pool: string | null
  /** What the coordinator lets it receive; null when no coordinator registry names it. */
  trust: HostTrustTier | null
}

/** A row that names where it runs (terminal list/show, worker-list); absent from older Orcas. */
export type WithRunLocation<T> = T & { host?: HostRunLocation }

/** The coordinator's record of the host, read only while the fleet is on. */
export type HostRunRegistryFacts = {
  hostClass: HostClass
  labels: Record<string, string>
  trust: HostTrustTier
}

export type HostRunLocationInput = {
  hostId: ExecutionHostId
  name: string
  /** This host runs a fleet's coordinator (its own Fleet is on, or it advertises one). */
  isCoordinator?: boolean
  /** The host is a VM this Orca (or a recipe) made. */
  isVm?: boolean
  registered?: HostRunRegistryFacts | null
}

function runtimeKind(input: HostRunLocationInput): HostRunLocationKind {
  const hostClass = input.registered?.hostClass
  if (hostClass === 'ephemeral') {
    return 'pod'
  }
  if (hostClass === 'coordinator' || input.isCoordinator) {
    return 'coordinator'
  }
  return input.isVm ? 'vm' : 'paired'
}

/** One answer for every surface (tab strip, chat header, phone, CLI); unparsable ids read as
 *  paired, never local, so a malformed remote host is not shown as this machine. */
export function resolveHostRunLocation(input: HostRunLocationInput): HostRunLocation {
  const parsed = parseExecutionHostId(input.hostId)
  let kind: HostRunLocationKind
  if (parsed?.kind === 'local') {
    kind = input.isCoordinator ? 'coordinator' : 'local'
  } else if (parsed?.kind === 'ssh') {
    kind = input.isVm || isOwnedSshTargetId(parsed.targetId) ? 'vm' : 'ssh'
  } else {
    kind = runtimeKind(input)
  }
  const pool = input.registered?.labels.pool?.trim() || null
  return {
    hostId: input.hostId,
    name: input.name.trim() || input.hostId,
    kind,
    pool,
    trust: input.registered?.trust ?? null
  }
}

const KIND_WORDS: Record<HostRunLocationKind, string> = {
  local: 'this machine',
  coordinator: 'coordinator',
  paired: 'paired host',
  vm: 'VM',
  pod: 'pod',
  ssh: 'SSH host'
}

/** Rows another Orca answered: its "this machine" is, to the caller, that paired host. */
export function seenFromCaller<T extends { host?: HostRunLocation }>(
  rows: T[],
  answeredElsewhere: boolean
): T[] {
  return answeredElsewhere
    ? rows.map((row) =>
        row.host?.kind === 'local'
          ? { ...row, host: { ...row.host, kind: 'paired' as const } }
          : row
      )
    : rows
}

/** "orca-pool-3 (pod, pool k8s-light, trust restricted)" for CLI lines and logs. */
export function formatHostRunLocation(location: HostRunLocation): string {
  const details = [
    KIND_WORDS[location.kind],
    location.pool ? `pool ${location.pool}` : null,
    location.trust ? `trust ${location.trust}` : null
  ].filter(Boolean)
  return `${location.name} (${details.join(', ')})`
}

/** The host a PTY id names when its id carries one; null leaves the caller's own answer. */
export function executionHostIdOfPtyId(ptyId: string | null | undefined): ExecutionHostId | null {
  if (!ptyId) {
    return null
  }
  const remote = parseRemoteRuntimePtyId(ptyId)
  if (remote?.environmentId) {
    return toRuntimeExecutionHostId(remote.environmentId)
  }
  const ssh = parseAppSshPtyId(ptyId)
  return ssh ? toSshExecutionHostId(ssh.connectionId) : null
}
