import { listEphemeralVmRuntimes } from './ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from './ephemeral-vm-runtimes'
import { isRuntimeOwnedSshTargetId } from '../../execution-host/execution-host'
import type { ManagedOrcadDeploymentSummary } from '../../execution-host/managed-orcad-execution-host'
import {
  isEphemeralVmRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type RuntimeEnvironmentSource
} from '../host-catalog/runtime-environments'

/** Only a VM's own environments (paired, or over its runtime-owned SSH target) can be asleep. */
export function isRecipeVmRuntimeEnvironment(environment: {
  source?: RuntimeEnvironmentSource
  orcadDeployment?: ManagedOrcadDeploymentSummary | null
}): boolean {
  const deployment = environment.orcadDeployment
  const sshTargetId =
    deployment && deployment.kind !== 'wsl' && typeof deployment.sshTargetId === 'string'
      ? deployment.sshTargetId.trim()
      : null
  return isEphemeralVmRuntimeEnvironment(environment) || isRuntimeOwnedSshTargetId(sshTargetId)
}

/** The live recipe VM serving a runtime environment, if any. */
export function findEnvironmentEphemeralVmRuntime(
  userDataPath: string,
  environment: Pick<KnownRuntimeEnvironment, 'id' | 'source' | 'orcadDeployment'>
): (EphemeralVmRuntimeRecord & { workspaceId: string }) | undefined {
  // Why: the VM store read stays off every non-VM environment call.
  if (!isRecipeVmRuntimeEnvironment(environment)) {
    return undefined
  }
  const runtime = listEphemeralVmRuntimes(userDataPath).find(
    (entry) =>
      entry.runtimeEnvironmentId === environment.id &&
      entry.status !== 'cleaned' &&
      entry.status !== 'cleanup_pending'
  )
  return runtime?.workspaceId ? { ...runtime, workspaceId: runtime.workspaceId } : undefined
}

/** A VM in this state has no server to reach until its recipe resumes it. */
export function isEphemeralVmSuspended(runtime: Pick<EphemeralVmRuntimeRecord, 'status'>): boolean {
  return runtime.status === 'suspended' || runtime.status === 'resume_failed'
}
