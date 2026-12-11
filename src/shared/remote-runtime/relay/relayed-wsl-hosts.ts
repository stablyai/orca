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

const listeners = new Set<() => void>()

export function setRelayedWslHosts(next: readonly RelayedWslHostView[]): void {
  views = new Map(next.map((view) => [view.environmentId, view]))
  listeners.forEach((listener) => listener())
}

/** For views that show what a machine lists (a stopped host's reason): each new list notifies. */
export function subscribeRelayedWslHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The current list's identity, which changes with every list read. */
export function relayedWslHostsSnapshot(): ReadonlyMap<string, RelayedWslHostView> {
  return views
}

export function readRelayedWslHosts(): readonly RelayedWslHostView[] {
  return [...views.values()]
}

/** The relayed hosts whose catalogs load now: a stopped or unrelayable one has none to read. */
export function loadableRelayedWslHostIds(hosts: readonly RelayedWslHostView[]): string[] {
  return hosts
    .filter((host) => host.relay === 'ready' && !host.stopped && !host.needsUpdate)
    .map((host) => host.environmentId)
}

/** The listed relayed WSL host `hostId` names; null for every other host. */
export function relayedWslHostOf(hostId: string | null | undefined): RelayedWslHostView | null {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? (views.get(host.environmentId) ?? null) : null
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export const RELAYED_WSL_HOST_DETAIL = 'WSL host'

export function formatRelayedWslHostLabel(distro: string, machine: string, t?: Translate): string {
  return t
    ? t('hosts.relayedWsl.label', '{{distro}} on {{machine}}', { distro, machine })
    : `${distro} on ${machine}`
}

export function formatRelayedWslHostDetail(t?: Translate): string {
  return t ? t('executionHost.detail.wslHost', 'WSL host') : RELAYED_WSL_HOST_DETAIL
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
      label: formatRelayedWslHostLabel(view.distro, pairedName),
      detail: RELAYED_WSL_HOST_DETAIL,
      ...(view.needsUpdate
        ? { health: 'blocked' as const, blockedReason: 'incompatible' as const }
        : {
            health:
              view.relay !== 'ready' || view.stopped
                ? ('disconnected' as const)
                : (paired?.health ?? 'connecting')
          })
    })
  }
}
