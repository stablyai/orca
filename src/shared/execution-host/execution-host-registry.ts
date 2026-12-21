import {
  LOCAL_EXECUTION_HOST_ID,
  getLocalExecutionHostLabel,
  getSettingsFocusedExecutionHostId,
  getRepoDialableSshTargetId,
  isOwnedSshTargetId,
  normalizeHostPart,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from './execution-host'
import type { SshConnectionState } from '../remote-runtime/ssh/ssh-types'
import type { RuntimeEnvironmentSource } from '../remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '../settings/global-settings-types'
import type { Repo } from '../repository/repo-types'
import { isRepoOnProjectsHiddenHost } from '../project/catalog/hidden-projects'
import { annotateManagedOrcadExecutionHosts } from './managed-orcad-execution-host'
import {
  annotateRelayedWslHosts,
  formatRelayedWslHostLabel,
  readRelayedWslHosts,
  relayedWslHostOf
} from '../remote-runtime/relay/relayed-wsl-hosts'
import {
  foldRelayedWslDirectCopies,
  relayedWslDirectCopies
} from '../remote-runtime/relay/relayed-wsl-direct-copies'
import { getSshConnectionHealth, type EphemeralVmHostLifecycle } from './execution-host-health'
import { applyEphemeralVmHostLifecycles } from './execution-host-vm-lifecycle'
import type {
  ExecutionHostRegistryEntry,
  RuntimeStatusByEnvironmentId,
  ExecutionHostSource,
  RuntimeEnvironmentSummary
} from './execution-host-registry-entry'
import {
  runtimeCompatibility,
  runtimeControlHealth,
  runtimeHealth
} from './runtime-execution-host-health'

function setHost(
  hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>,
  entry: ExecutionHostRegistryEntry
): void {
  const existing = hosts.get(entry.id)
  if (!existing) {
    hosts.set(entry.id, entry)
    return
  }
  if (existing.health !== 'disconnected') {
    return
  }
  // Health upgrades must retain the first friendly label/source seeded before id-only fallbacks.
  hosts.set(entry.id, { ...entry, label: existing.label, source: existing.source ?? entry.source })
}

function addRuntimeHost(
  hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>,
  environmentId: string,
  label: string,
  source: RuntimeEnvironmentSource | undefined,
  statusByEnvironmentId: RuntimeStatusByEnvironmentId | undefined
): void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const runtimeStatus = statusByEnvironmentId?.get(environmentId)
  const status = runtimeStatus?.status
  const snapshot = runtimeStatus?.snapshot
  const metadata = status ?? snapshot?.status
  const compatibility = runtimeCompatibility(metadata)
  const remoteControl = runtimeStatus?.remoteControl ?? status?.remoteControl
  // Status owners withdraw verified on socket loss, so it proves reachability while shared control connects (#10704).
  const reachable =
    snapshot?.transport === 'ready'
      ? snapshot.verification !== 'checking'
      : snapshot?.verification === 'verified' && snapshot.transport !== 'disconnected'
  const controlHealth = snapshot?.retired
    ? 'disconnected'
    : snapshot?.verification === 'blocked'
      ? 'blocked'
      : reachable
        ? compatibility?.kind === 'blocked'
          ? 'blocked'
          : 'available'
        : !runtimeStatus ||
            snapshot?.verification === 'checking' ||
            snapshot?.transport === 'disconnected' ||
            snapshot?.transport === 'connecting'
          ? 'connecting'
          : runtimeControlHealth(remoteControl)
  const health = controlHealth ?? runtimeHealth(status, compatibility, remoteControl)
  const blockedReason =
    health === 'blocked'
      ? (snapshot?.verification === 'blocked' && snapshot.blockedReason) || 'incompatible'
      : undefined
  setHost(hosts, {
    id: hostId,
    kind: 'runtime',
    label,
    detail: 'Orca server',
    health,
    ...(blockedReason ? { blockedReason } : {}),
    compatibility: compatibility ?? undefined,
    capabilities: metadata?.capabilities,
    appVersion: runtimeStatus?.appVersion ?? metadata?.appVersion ?? null,
    protocolVersion: metadata?.runtimeProtocolVersion ?? metadata?.protocolVersion ?? null,
    minCompatibleClientVersion:
      metadata?.minCompatibleRuntimeClientVersion ?? metadata?.minCompatibleMobileVersion ?? null,
    platform: metadata?.hostPlatform ?? null,
    remoteControlState: remoteControl ?? null,
    ...(source ? { source } : {})
  })
}

export function buildExecutionHostRegistry(args: {
  repos: readonly Pick<Repo, 'connectionId' | 'executionHostId'>[]
  settings: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null | undefined
  hostSource?: ExecutionHostSource
  sshTargetLabels?: ReadonlyMap<string, string>
  sshConnectionStates?: ReadonlyMap<string, SshConnectionState>
  runtimeEnvironments?: readonly RuntimeEnvironmentSummary[]
  runtimeStatusByEnvironmentId?: RuntimeStatusByEnvironmentId
  // Per-host user labels must appear wherever this registry feeds.
  hostLabelOverrides?: ReadonlyMap<ExecutionHostId, string>
  /** Defaults to this process's platform, which only the host itself may use. */
  localHostLabel?: string
  localHostLabelIsDefault?: boolean
  /** VM runtime records by the server they host; their lifecycle outranks transport health. */
  ephemeralVmHosts?: readonly EphemeralVmHostLifecycle[]
}): ExecutionHostRegistryEntry[] {
  const hosts = new Map<ExecutionHostId, ExecutionHostRegistryEntry>()
  hosts.set(LOCAL_EXECUTION_HOST_ID, {
    id: LOCAL_EXECUTION_HOST_ID,
    kind: 'local',
    label: args.localHostLabel ?? getLocalExecutionHostLabel(),
    isDefaultLocalLabel: args.localHostLabelIsDefault ?? args.localHostLabel == null,
    detail: 'This computer',
    health: 'local'
  })

  for (const environment of args.runtimeEnvironments ?? []) {
    const environmentId = normalizeHostPart(environment.id)
    if (!environmentId) {
      continue
    }
    addRuntimeHost(
      hosts,
      environmentId,
      normalizeHostPart(environment.name) ?? environmentId,
      environment.source,
      args.runtimeStatusByEnvironmentId
    )
  }
  for (const [environmentId, entry] of args.runtimeStatusByEnvironmentId ?? []) {
    // A shared agent's host is reached for its agent alone, never listed as one of this user's hosts.
    if (entry.snapshot?.sharedHost) {
      continue
    }
    addRuntimeHost(
      hosts,
      environmentId,
      environmentId,
      undefined,
      args.runtimeStatusByEnvironmentId
    )
  }

  const focusedHost = getSettingsFocusedExecutionHostId(args.settings)
  const parsedFocusedHost = parseExecutionHostId(focusedHost)
  if (parsedFocusedHost?.kind === 'runtime' && args.hostSource !== 'configured-only') {
    addRuntimeHost(
      hosts,
      parsedFocusedHost.environmentId,
      parsedFocusedHost.environmentId,
      undefined,
      args.runtimeStatusByEnvironmentId
    )
  }

  const sshTargetIds = new Set<string>()
  if (args.hostSource !== 'configured-only') {
    for (const repo of args.repos) {
      const parsedHost = parseExecutionHostId(repo.executionHostId)
      if (parsedHost?.kind === 'runtime' && !isRepoOnProjectsHiddenHost(repo)) {
        addRuntimeHost(
          hosts,
          parsedHost.environmentId,
          parsedHost.environmentId,
          undefined,
          args.runtimeStatusByEnvironmentId
        )
      }
      // VM-owned SSH targets are plumbing and must stay out of visible run targets.
      if (parsedHost?.kind === 'ssh' && !isOwnedSshTargetId(parsedHost.targetId)) {
        sshTargetIds.add(parsedHost.targetId)
      }
    }
  }
  for (const targetId of args.sshTargetLabels?.keys() ?? []) {
    const normalized = normalizeHostPart(targetId)
    if (normalized && !isOwnedSshTargetId(normalized)) {
      sshTargetIds.add(normalized)
    }
  }
  if (args.hostSource !== 'configured-only') {
    for (const repo of args.repos) {
      // A paired-server repo’s raw connectionId belongs to that server and is not client-dialable.
      const targetId = getRepoDialableSshTargetId(repo)
      if (targetId && !isOwnedSshTargetId(targetId)) {
        sshTargetIds.add(targetId)
      }
    }
  }

  for (const targetId of sshTargetIds) {
    const state = args.sshConnectionStates?.get(targetId)
    setHost(hosts, {
      id: toSshExecutionHostId(targetId),
      kind: 'ssh',
      label: args.sshTargetLabels?.get(targetId) || targetId,
      detail: 'SSH',
      health: getSshConnectionHealth(state?.status),
      connectionStatus: state?.status
    })
  }

  // Paired machines' own WSL hosts, listed whether or not their projects have loaded yet.
  for (const view of readRelayedWslHosts()) {
    addRuntimeHost(hosts, view.environmentId, view.label, undefined, undefined)
  }
  annotateRelayedWslHosts(hosts)
  annotateManagedOrcadExecutionHosts({
    hosts,
    runtimeEnvironments: args.runtimeEnvironments ?? [],
    sshConnectionStates: args.sshConnectionStates
  })
  // A relayed WSL host this client also pairs directly folds into the direct pairing's row.
  foldRelayedWslDirectCopies(
    hosts,
    relayedWslDirectCopies(
      readRelayedWslHosts(),
      args.runtimeEnvironments ?? [],
      args.runtimeStatusByEnvironmentId
    )
  )
  applyEphemeralVmHostLifecycles(hosts, args.ephemeralVmHosts, args.runtimeStatusByEnvironmentId)

  const overrides = args.hostLabelOverrides
  if (!overrides || overrides.size === 0) {
    return [...hosts.values()]
  }
  const resolveOverride = (host: ExecutionHostRegistryEntry): string | undefined => {
    const visible = host.mergedIntoHostId ? (hosts.get(host.mergedIntoHostId) ?? host) : host
    // Managed twins prefer the SSH override, then a legacy runtime override, on both routes.
    const sshAliasId = visible.aliasHostIds?.find((aliasHostId) => aliasHostId.startsWith('ssh:'))
    return (
      (sshAliasId ? overrides.get(sshAliasId) : undefined) ??
      overrides.get(visible.id) ??
      visible.aliasHostIds?.map((aliasHostId) => overrides.get(aliasHostId)).find(Boolean)
    )
  }
  return [...hosts.values()].map((host) => {
    const directLabel = resolveOverride(host)
    if (directLabel) {
      return {
        ...host,
        label: directLabel,
        ...(host.kind === 'local' ? { isDefaultLocalLabel: false } : {})
      }
    }
    const relayed = relayedWslHostOf(host.id)
    if (relayed) {
      const parentHostId = toRuntimeExecutionHostId(relayed.pairedEnvironmentId)
      const parent = hosts.get(parentHostId)
      const parentLabel = parent ? resolveOverride(parent) : overrides.get(parentHostId)
      if (parentLabel) {
        return { ...host, label: formatRelayedWslHostLabel(relayed.distro, parentLabel) }
      }
    }
    return host
  })
}
