import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import type { ExecutionHostHealth } from '../../execution-host/execution-host-health'
import {
  pickerExecutionHosts,
  type ManagedOrcadDeploymentSummary
} from '../../execution-host/managed-orcad-execution-host'
import type { RuntimeCompatVerdict } from '../protocol/protocol-compat'
import type { RuntimeEnvironmentSource } from './runtime-environments'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../host-status/runtime-host-status'
import type { SshConnectionState } from '../ssh/ssh-types'
import { getPairedDeviceIdsByEnvironment } from '../../workspace-view/workspace-creator-visibility'

export type PairedServerHostInputs = {
  environments: readonly {
    id: string
    name?: string | null
    runtimeId?: string | null
    source?: RuntimeEnvironmentSource
    orcadDeployment?: ManagedOrcadDeploymentSummary | null
    pairedDeviceId?: string
  }[]
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  sshTargetLabels: ReadonlyMap<string, string>
  sshConnectionStates: ReadonlyMap<string, SshConnectionState>
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>
}

/** A configured server's header facts: health and compatibility from the desktop's own status. */
export type PairedServerHost = {
  hostId: `runtime:${string}`
  environmentId: string
  label: string
  health: ExecutionHostHealth
  compatibility: RuntimeCompatVerdict['kind'] | null
  /** The desktop's own device id on that server, which "Hide other devices" compares against. */
  pairedDeviceId: string | null
  /** The server's store identity from its last verified descriptor; null once contact is revoked. */
  installationId: string | null
  /** The server process last verified, with its saved runtime as fallback. */
  runtimeId: string | null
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
      hostLabelOverrides: inputs.hostLabelOverrides
    })
  ).flatMap((entry) => {
    const parsed = parseExecutionHostId(entry.id)
    if (parsed?.kind !== 'runtime' || !environmentById.has(parsed.environmentId)) {
      return []
    }
    return [
      {
        hostId: parsed.id,
        environmentId: parsed.environmentId,
        label: entry.label,
        health: entry.health,
        compatibility: entry.compatibility?.kind ?? null,
        pairedDeviceId: deviceIds.get(parsed.environmentId) ?? null,
        installationId: verifiedInstallationId(
          inputs.statusByEnvironmentId.get(parsed.environmentId)
        ),
        runtimeId:
          lastVerifiedRuntimeStatus(inputs.statusByEnvironmentId.get(parsed.environmentId))
            ?.runtimeId ??
          environmentById.get(parsed.environmentId)?.runtimeId ??
          null
      }
    ]
  })
}

/** Same rule as buildCrossStoreLineageView: a revoked server neither nests nor parents. */
function verifiedInstallationId(status: RuntimeEnvironmentStatus | undefined): string | null {
  if (!status || isRuntimeHostContactRevoked(status)) {
    return null
  }
  return lastVerifiedRuntimeStatus(status)?.hostDescriptor?.installationId ?? null
}
