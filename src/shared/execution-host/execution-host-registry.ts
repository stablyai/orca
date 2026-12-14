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
  readRelayedWslHosts
} from '../remote-runtime/relay/relayed-wsl-hosts'
import { directlyPairedTwinEnvironmentIds } from '../remote-runtime/relay/relayed-wsl-host-twin'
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

/** A WSL host relayed through a machine this client also pairs directly is one computer: the direct
 *  row stands for it while that pairing is available, as an SSH host stands for its managed server. */
function mergeDirectlyPairedWslTwins(
  hosts: Map<ExecutionHostId, ExecutionHostRegistryEntry>,
  statusByEnvironmentId: RuntimeStatusByEnvironmentId | undefined,
  runtimeEnvironments: readonly RuntimeEnvironmentSummary[]
): void {
  for (const view of readRelayedWslHosts()) {
    const relayedHostId = toRuntimeExecutionHostId(view.environmentId)
    const relayedHost = hosts.get(relayedHostId)
    if (!relayedHost || relayedHost.mergedIntoHostId) {
      continue
    }
    const shown = directlyPairedTwinEnvironmentIds(view, {
      environments: runtimeEnvironments,
      statuses: statusByEnvironmentId
    })
      .map((environmentId) => ({
        environmentId,
        host: hosts.get(toRuntimeExecutionHostId(environmentId))
      }))
      .find(
        (candidate): candidate is { environmentId: string; host: ExecutionHostRegistryEntry } => {
          if (!candidate.host || candidate.host.mergedIntoHostId) {
            return false
          }
          // A picker without statuses still prefers a direct pairing; a known unavailable one leaves the relay shown.
          return (
            !statusByEnvironmentId?.get(candidate.environmentId) ||
            candidate.host.health === 'available'
          )
        }
      )
    if (!shown) {
      continue
    }
    const direct = shown.host
    hosts.set(direct.id, {
      ...direct,
      aliasHostIds: [...(direct.aliasHostIds ?? []), relayedHostId]
    })
    hosts.set(relayedHostId, {
      ...relayedHost,
      label: direct.label,
      mergedIntoHostId: direct.id
    })
  }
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
  mergeDirectlyPairedWslTwins(
    hosts,
    args.runtimeStatusByEnvironmentId,
    args.runtimeEnvironments ?? []
  )
  applyEphemeralVmHostLifecycles(hosts, args.ephemeralVmHosts, args.runtimeStatusByEnvironmentId)

  const overrides = args.hostLabelOverrides
  if (!overrides || overrides.size === 0) {
    return [...hosts.values()]
  }
  return [...hosts.values()].map((host) => {
    // A rename on a merged-away alias still names the merged row.
    const label =
      overrides.get(host.id) ??
      host.aliasHostIds?.map((aliasHostId) => overrides.get(aliasHostId)).find(Boolean)
    return label
      ? { ...host, label, ...(host.kind === 'local' ? { isDefaultLocalLabel: false } : {}) }
      : host
  })
}
