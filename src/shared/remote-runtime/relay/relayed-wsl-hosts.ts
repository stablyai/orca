// Paired machines' own WSL hosts this window reaches through them. Set by the window that lists them
// (relayed-wsl-host-catalog.ts); read wherever hosts are labelled, as hidden-projects.ts is.
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../execution-host/execution-host-registry-entry'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

let views: ReadonlyMap<string, RelayedWslHostView> = new Map()
let viewsKey = '[]'
let answeredMachines: ReadonlySet<string> = new Set()
let answeredMachinesKey = ''

const listeners = new Set<() => void>()
// Machines whose contact dropped since they last answered a list: what they listed may be out of
// date (a host may have stopped idle meanwhile), so nothing automatic follows their hosts until a
// fresh list answers (E9).
let unverifiedMachines: ReadonlySet<string> = new Set()

function republish(): void {
  views = new Map(views)
  listeners.forEach((listener) => listener())
}

/** A paired machine's contact dropped: its last list no longer says which hosts are awake. */
export function markRelayedWslMachineUnverified(pairedEnvironmentId: string): void {
  if (!unverifiedMachines.has(pairedEnvironmentId)) {
    unverifiedMachines = new Set([...unverifiedMachines, pairedEnvironmentId])
    republish()
  }
}

/** These machines just answered a host list: theirs is current again. */
export function noteRelayedWslMachinesListed(pairedEnvironmentIds: readonly string[]): void {
  const next = new Set(unverifiedMachines)
  pairedEnvironmentIds.forEach((id) => next.delete(id))
  if (next.size !== unverifiedMachines.size) {
    unverifiedMachines = next
    republish()
  }
}

export function isRelayedWslMachineUnverified(pairedEnvironmentId: string): boolean {
  return unverifiedMachines.has(pairedEnvironmentId)
}

export function setRelayedWslHosts(
  next: readonly RelayedWslHostView[],
  answeredMachineIds?: readonly string[]
): void {
  const nextViewsKey = JSON.stringify(next)
  const nextAnswered = answeredMachineIds
    ? new Set(answeredMachineIds)
    : new Set(next.map((view) => view.pairedEnvironmentId))
  const nextAnsweredKey = [...nextAnswered].sort().join('\u0000')
  if (nextViewsKey === viewsKey && nextAnsweredKey === answeredMachinesKey) {
    return
  }
  views = new Map(next.map((view) => [view.environmentId, view]))
  viewsKey = nextViewsKey
  answeredMachines = nextAnswered
  answeredMachinesKey = nextAnsweredKey
  listeners.forEach((listener) => listener())
}

/** Paired machines that have answered a WSL host list this session. */
export function readAnsweredRelayedWslMachines(): ReadonlySet<string> {
  return answeredMachines
}

/** For views that show what a machine lists (a stopped host's reason): notifies when the list changes. */
export function subscribeRelayedWslHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The current list's identity, which changes when the list changes. */
export function relayedWslHostsSnapshot(): ReadonlyMap<string, RelayedWslHostView> {
  return views
}

export function readRelayedWslHosts(): readonly RelayedWslHostView[] {
  return [...views.values()]
}

/** The relayed hosts whose catalogs load now: a stopped or unrelayable one has none to read. */
export function loadableRelayedWslHostIds(hosts: readonly RelayedWslHostView[]): string[] {
  return hosts.filter(isLoadableRelayedWslHost).map((host) => host.environmentId)
}

/** Whether its machine relays to it now; a stopped host is never asked, only its machine starts it. */
export function isLoadableRelayedWslHost(host: RelayedWslHostView): boolean {
  return host.relay === 'ready' && !host.stopped && !host.needsUpdate
}

/** Whether nothing but a person's call may reach it: streams and bot reads open on their own, so
 *  they follow only a host that is loadable and awake, never one its machine stopped idle (E9). */
export function isFollowableRelayedWslHost(host: RelayedWslHostView): boolean {
  return (
    isLoadableRelayedWslHost(host) &&
    !host.idle &&
    !unverifiedMachines.has(host.pairedEnvironmentId)
  )
}

/** The relayed hosts anything automatic may read: never one its machine stopped idle (E9). */
export function followableRelayedWslHostIds(hosts: readonly RelayedWslHostView[]): string[] {
  return hosts.filter(isFollowableRelayedWslHost).map((host) => host.environmentId)
}

/** The listed relayed WSL host `hostId` names; null for every other host. */
export function relayedWslHostOf(hostId: string | null | undefined): RelayedWslHostView | null {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? (views.get(host.environmentId) ?? null) : null
}

/** A machine lists a host it stopped idle as not relayable (nothing answers until it wakes), yet
 *  it sleeps on purpose and a person's call wakes it: asleep, muted like a suspended VM, while its
 *  machine is connected to wake it. */
function relayedWslHostHealth(
  view: RelayedWslHostView,
  machine: ExecutionHostRegistryEntry['health'] | undefined
): ExecutionHostRegistryEntry['health'] {
  if (view.stopped) {
    return 'disconnected'
  }
  if (view.idle) {
    return machine === 'available' ? 'suspended' : 'disconnected'
  }
  return view.relay !== 'ready' ? 'disconnected' : (machine ?? 'connecting')
}

/** Names each relayed WSL host after its distro and the machine it runs on, which also decides its
 *  health: it is reachable only while that machine is, and only that machine ever starts it. */
export function annotateRelayedWslHosts(hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>) {
  for (const [hostId, host] of hosts) {
    const view = relayedWslHostOf(hostId)
    if (!view) {
      continue
    }
    const paired = hosts.get(toRuntimeExecutionHostId(view.pairedEnvironmentId))
    const pairedName = paired?.label ?? view.pairedName
    hosts.set(hostId, {
      ...host,
      label: `${view.distro} on ${pairedName}`,
      detail: 'WSL host',
      ...(view.needsUpdate
        ? { health: 'blocked' as const, blockedReason: 'incompatible' as const }
        : { health: relayedWslHostHealth(view, paired?.health) })
    })
  }
}
