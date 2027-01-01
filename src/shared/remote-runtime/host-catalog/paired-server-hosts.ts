import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import type {
  EphemeralVmHostLifecycle,
  ExecutionHostHealth,
  ExecutionHostVmState
} from '../../execution-host/execution-host-health'
import {
  pickerExecutionHosts,
  type ManagedOrcadDeploymentSummary
} from '../../execution-host/managed-orcad-execution-host'
import type { RuntimeCompatVerdict } from '../protocol/protocol-compat'
import type { RuntimeEnvironmentSource } from './runtime-environments'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus,
  type RuntimeHostBlockedReason
} from '../host-status/runtime-host-status'
import type { SshConnectionState } from '../ssh/ssh-types'
import { getPairedDeviceIdsByEnvironment } from '../../workspace-view/workspace-creator-visibility'

type PairedServerHostInputs = {
  environments: readonly {
    id: string
    name?: string | null
    source?: RuntimeEnvironmentSource
    orcadDeployment?: ManagedOrcadDeploymentSummary | null
    pairedDeviceId?: string
    installationId?: string
  }[]
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  sshTargetLabels: ReadonlyMap<string, string>
  sshConnectionStates: ReadonlyMap<string, SshConnectionState>
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>
  ephemeralVmHosts?: readonly EphemeralVmHostLifecycle[]
}

/** A configured server's header facts: health and compatibility from the desktop's own status. */
type PairedServerHost = {
  hostId: `runtime:${string}`
  environmentId: string
  label: string
  health: ExecutionHostHealth
  blockedReason?: RuntimeHostBlockedReason
  vmState?: ExecutionHostVmState
  compatibility: RuntimeCompatVerdict['kind'] | null
  /** The desktop's own device id on that server, which "Hide other devices" compares against. */
  pairedDeviceId: string | null
  /** The server's store identity from its last verified descriptor; null once contact is revoked. */
  installationId: string | null
}

/** The servers the desktop shows, as its sidebar maps them; a managed server folds into its SSH host. */
export function describePairedServerHosts(inputs: PairedServerHostInputs): PairedServerHost[] {
  const deviceIds = getPairedDeviceIdsByEnvironment(
    inputs.environments,
    inputs.statusByEnvironmentId
  )
  const environmentById = new Map(
    inputs.environments.map((environment) => [environment.id, environment])
  )
  return pickerExecutionHosts(
    buildExecutionHostRegistry({
      repos: [],
      settings: null,
      hostSource: 'configured-only',
      sshTargetLabels: inputs.sshTargetLabels,
      sshConnectionStates: inputs.sshConnectionStates,
      runtimeEnvironments: inputs.environments,
      runtimeStatusByEnvironmentId: inputs.statusByEnvironmentId,
      hostLabelOverrides: inputs.hostLabelOverrides,
      ...(inputs.ephemeralVmHosts ? { ephemeralVmHosts: inputs.ephemeralVmHosts } : {})
    })
  ).flatMap((entry) => {
    const parsed = parseExecutionHostId(entry.id)
    const environment =
      parsed?.kind === 'runtime' ? environmentById.get(parsed.environmentId) : undefined
    if (!parsed || parsed.kind !== 'runtime' || !environment) {
      return []
    }
    return [
      {
        hostId: parsed.id,
        environmentId: parsed.environmentId,
        label: entry.label,
        health: entry.health,
        ...(entry.blockedReason ? { blockedReason: entry.blockedReason } : {}),
        ...(entry.vmState ? { vmState: entry.vmState } : {}),
        compatibility: entry.compatibility?.kind ?? null,
        pairedDeviceId: deviceIds.get(parsed.environmentId) ?? null,
        installationId: verifiedInstallationId(
          inputs.statusByEnvironmentId.get(parsed.environmentId),
          environment.installationId
        )
      }
    ]
  })
}

/** Same rule as buildCrossStoreLineageView: a revoked server neither nests nor parents. */
function verifiedInstallationId(
  status: RuntimeEnvironmentStatus | undefined,
  persistedInstallationId: string | undefined
): string | null {
  if (isRuntimeHostContactRevoked(status)) {
    return null
  }
  const verified = lastVerifiedRuntimeStatus(status)
  if (verified) {
    return verified.hostDescriptor?.installationId ?? null
  }
  return persistedInstallationId ?? null
}
