// Paired machines' own WSL hosts this window reaches through them. Set by the window that lists them
// (relayed-wsl-host-catalog.ts); read wherever hosts are labelled, as hidden-projects.ts is.
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ExecutionHostRegistryEntry } from '../../execution-host/execution-host-registry-entry'
import { parseRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

let views: ReadonlyMap<string, RelayedWslHostView> = new Map()
let viewsKey = '[]'
let answeredMachines: ReadonlySet<string> = new Set()
let answeredMachinesKey = ''

const listeners = new Set<() => void>()
// Machines whose contact dropped since they last answered a list: what they listed may be out of
// date (a host may have stopped idle meanwhile), so nothing automatic follows their hosts until a
// fresh list answers.
let unverifiedMachines: ReadonlySet<string> = new Set()
// Bumped at each contact drop and regain: a list read that started before a machine's latest one
// may carry the pre-outage list, so only a read started since can vouch for it again.
let contactEpoch = 0
const contactChangedAt = new Map<string, number>()

function republish(): void {
  views = new Map(views)
  listeners.forEach((listener) => listener())
}

/** Taken when a host-list read starts; pass it back with the machines that read answered for. */
export function relayedWslContactEpoch(): number {
  return contactEpoch
}

export function relayedWslMachineContactEpoch(pairedEnvironmentId: string): number {
  return contactChangedAt.get(pairedEnvironmentId) ?? 0
}

/** A paired machine's contact dropped: its last list no longer says which hosts are awake. */
export function markRelayedWslMachineUnverified(pairedEnvironmentId: string): void {
  contactChangedAt.set(pairedEnvironmentId, ++contactEpoch)
  if (!unverifiedMachines.has(pairedEnvironmentId)) {
    unverifiedMachines = new Set([...unverifiedMachines, pairedEnvironmentId])
    republish()
  }
}

/** Contact came back: a read already in flight began before this and can't clear the machine. */
export function noteRelayedWslMachineContactRegained(pairedEnvironmentId: string): void {
  if (unverifiedMachines.has(pairedEnvironmentId)) {
    contactChangedAt.set(pairedEnvironmentId, ++contactEpoch)
  }
}

/** Paired machines removed: nothing of their contact outlives them, so a machine paired again
 *  under the same id starts as any newly listed one does. */
export function forgetRelayedWslMachineContact(pairedEnvironmentIds: readonly string[]): void {
  for (const id of pairedEnvironmentIds) {
    contactChangedAt.delete(id)
  }
  const next = new Set([...unverifiedMachines].filter((id) => !pairedEnvironmentIds.includes(id)))
  if (next.size !== unverifiedMachines.size) {
    unverifiedMachines = next
    republish()
  }
}

/** The machines a host-list read answered for, and when that read started. */
export type RelayedWslMachinesListed = {
  machineIds: readonly string[]
  readStartedAt: number
}

/** Unverified machines once `listed` answered: each is current again unless its contact dropped
 *  or came back after that read started. */
function verifiedBy(listed: RelayedWslMachinesListed | undefined): ReadonlySet<string> {
  if (!listed) {
    return unverifiedMachines
  }
  const next = new Set(unverifiedMachines)
  for (const id of listed.machineIds) {
    if (relayedWslMachineContactEpoch(id) <= listed.readStartedAt) {
      next.delete(id)
    }
  }
  return next.size === unverifiedMachines.size ? unverifiedMachines : next
}

/** These machines answered a host list read: theirs is current again (see verifiedBy). */
export function noteRelayedWslMachinesListed(
  pairedEnvironmentIds: readonly string[],
  readStartedAt: number
): void {
  const next = verifiedBy({ machineIds: pairedEnvironmentIds, readStartedAt })
  if (next !== unverifiedMachines) {
    unverifiedMachines = next
    republish()
  }
}

export function isRelayedWslMachineUnverified(pairedEnvironmentId: string): boolean {
  return unverifiedMachines.has(pairedEnvironmentId)
}

/** Publishes a list, and verifies the machines it answered for in the same step: no listener ever
 *  sees a machine verified alongside the list from before it answered. */
export function setRelayedWslHosts(
  next: readonly RelayedWslHostView[],
  answeredMachineIds?: readonly string[],
  listed?: RelayedWslMachinesListed
): void {
  const nextViewsKey = JSON.stringify(next)
  const nextAnswered = answeredMachineIds
    ? new Set(answeredMachineIds)
    : new Set(next.map((view) => view.pairedEnvironmentId))
  const nextAnsweredKey = [...nextAnswered].sort().join('\u0000')
  const nextUnverified = verifiedBy(listed)
  if (
    nextViewsKey === viewsKey &&
    nextAnsweredKey === answeredMachinesKey &&
    nextUnverified === unverifiedMachines
  ) {
    return
  }
  views = new Map(next.map((view) => [view.environmentId, view]))
  viewsKey = nextViewsKey
  answeredMachines = nextAnswered
  answeredMachinesKey = nextAnsweredKey
  unverifiedMachines = nextUnverified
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
 *  they follow only a host that is loadable and awake, never one its machine stopped idle. */
export function isFollowableRelayedWslHost(host: RelayedWslHostView): boolean {
  return (
    isLoadableRelayedWslHost(host) &&
    !host.idle &&
    !unverifiedMachines.has(host.pairedEnvironmentId)
  )
}

/** The relayed hosts anything automatic may read: never one its machine stopped idle. */
export function followableRelayedWslHostIds(hosts: readonly RelayedWslHostView[]): string[] {
  return hosts.filter(isFollowableRelayedWslHost).map((host) => host.environmentId)
}

/** The listed relayed WSL host `hostId` names; null for every other host. */
export function relayedWslHostOf(hostId: string | null | undefined): RelayedWslHostView | null {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? (views.get(host.environmentId) ?? null) : null
}

/** Its machine's latest list no longer names it: removed there, so nothing will bring it back here. */
export function isRemovedRelayedWslHost(environmentId: string | null): boolean {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  return (
    target !== null &&
    environmentId !== null &&
    answeredMachines.has(target.pairedEnvironmentId) &&
    !views.has(environmentId)
  )
}

/** The shared SSH hosts whose SSH target this client lists too, as a managed server names it. A
 *  desktop never merges them: another machine's answer must not claim one of its own SSH rows. */
export function relayedSshHostDeployments(): {
  id: string
  orcadDeployment: { sshTargetId: string }
}[] {
  return [...views.values()].flatMap(({ environmentId, sshTargetId, sshTargetListedHere }) =>
    sshTargetId && sshTargetListedHere
      ? [{ id: environmentId, orcadDeployment: { sshTargetId } }]
      : []
  )
}

/** The distro of a relayed WSL host, listed or not: its id names it too. A shared SSH host's label,
 *  while it is listed. */
export function relayedWslDistroOf(hostId: string | null | undefined): string | null {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return null
  }
  const listed = views.get(host.environmentId)?.distro
  if (listed) {
    return listed
  }
  const target = parseRelayedWslHostEnvironmentId(host.environmentId)
  return target?.kind === 'ssh' ? null : target?.hostEnvironmentId.replace(/^wsl:/, '') || null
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

export const RELAYED_WSL_HOST_DETAIL = 'WSL host'
// As the registry words this computer's own SSH hosts.
const RELAYED_SSH_HOST_DETAIL = 'SSH'

export function formatRelayedWslHostLabel(
  distro: string,
  machine: string,
  t: CopyTranslate = englishTranslate
): string {
  return t('hosts.relayedWsl.label', '{{distro}} on {{machine}}', { distro, machine })
}

/** An SSH host its machine no longer shares left only its id behind, which names nothing. */
export function formatUnlistedSshHostLabel(
  machine: string,
  t: CopyTranslate = englishTranslate
): string {
  return t('hosts.relayedSsh.unlisted', 'SSH host on {{machine}}', { machine })
}

export function formatRelayedWslHostDetail(t: CopyTranslate = englishTranslate): string {
  return t('executionHost.detail.wslHost', 'WSL host')
}

/** Names each relayed WSL host after its distro and the machine it runs on, which also decides its
 *  health: it is reachable only while that machine is, and only that machine ever starts it. */
export function annotateRelayedWslHosts(hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>) {
  for (const [hostId, host] of hosts) {
    const view = relayedWslHostOf(hostId)
    if (!view) {
      annotateUnlistedRelayedWslHost(hosts, host)
      continue
    }
    const paired = hosts.get(toRuntimeExecutionHostId(view.pairedEnvironmentId))
    const pairedName = paired?.label ?? view.pairedName
    hosts.set(hostId, {
      ...host,
      label: formatRelayedWslHostLabel(view.distro, pairedName),
      detail: view.sshTargetId ? RELAYED_SSH_HOST_DETAIL : RELAYED_WSL_HOST_DETAIL,
      ...(view.needsUpdate
        ? { health: 'blocked' as const, blockedReason: 'incompatible' as const }
        : { health: relayedWslHostHealth(view, paired?.health) })
    })
  }
}

/** Projects and chats still name a host its machine doesn't list: never show them its raw id. */
function annotateUnlistedRelayedWslHost(
  hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>,
  host: ExecutionHostRegistryEntry
): void {
  const parsed = parseExecutionHostId(host.id)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  const distro = relayedWslDistroOf(host.id)
  const machine = target && hosts.get(toRuntimeExecutionHostId(target.pairedEnvironmentId))
  if (!target || !machine) {
    return
  }
  const ssh = target.kind === 'ssh'
  if (!ssh && !distro) {
    return
  }
  hosts.set(host.id, {
    ...host,
    label:
      ssh || !distro
        ? formatUnlistedSshHostLabel(machine.label)
        : formatRelayedWslHostLabel(distro, machine.label),
    detail: ssh ? RELAYED_SSH_HOST_DETAIL : RELAYED_WSL_HOST_DETAIL,
    ...(isRemovedRelayedWslHost(environmentId) ? { health: 'disconnected' as const } : {})
  })
}
