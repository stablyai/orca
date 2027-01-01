import { listEphemeralVmRuntimes } from './ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from './ephemeral-vm-runtimes'
import {
  isEphemeralVmRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'

/** The live recipe VM serving a runtime environment, if any. */
export function findEnvironmentEphemeralVmRuntime(
  userDataPath: string,
  environment: Pick<KnownRuntimeEnvironment, 'id' | 'source' | 'orcadDeployment'>
): (EphemeralVmRuntimeRecord & { workspaceId: string }) | undefined {
  // Why: the VM store read stays off every non-VM environment call.
  if (!isEphemeralVmRuntimeEnvironment(environment)) {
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

/** A VM in this state has no server to reach until its recipe resumes or re-pairs it. */
export function isEphemeralVmSuspended(
  runtime: Pick<EphemeralVmRuntimeRecord, 'status' | 'resumePairingPending'>
): boolean {
  return (
    runtime.status === 'suspended' ||
    runtime.status === 'resume_failed' ||
    runtime.resumePairingPending === true
  )
}
