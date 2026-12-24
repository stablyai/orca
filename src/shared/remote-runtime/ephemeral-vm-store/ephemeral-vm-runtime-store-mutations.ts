import { submitEnvironmentStoreCommand } from '../host-store/runtime-environment-store-worker-client'
import { notifyEphemeralVmRuntimesChanged } from './ephemeral-vm-runtime-store-events'
import type { EphemeralVmRuntimeMutation } from './ephemeral-vm-runtime-store-command'
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmRuntimeStatusPatch
} from './ephemeral-vm-runtimes'

export async function mutateEphemeralVmRuntime(
  userDataPath: string,
  mutation: EphemeralVmRuntimeMutation
): Promise<EphemeralVmRuntimeRecord | undefined> {
  try {
    const response = await submitEnvironmentStoreCommand({
      operation: 'mutateEphemeralVmRuntime',
      args: [userDataPath, mutation]
    })
    if (response.operation !== 'mutateEphemeralVmRuntime') {
      throw new Error('Invalid ephemeral VM store worker response.')
    }
    return response.value
  } finally {
    // A worker failure may occur after a durable rename.
    notifyEphemeralVmRuntimesChanged()
  }
}

export async function writeEphemeralVmRuntimeStatus(
  userDataPath: string,
  runtimeId: string,
  patch: EphemeralVmRuntimeStatusPatch,
  expected?: Extract<EphemeralVmRuntimeMutation, { kind: 'update' }>['expected']
): Promise<EphemeralVmRuntimeRecord> {
  const updated = await mutateEphemeralVmRuntime(userDataPath, {
    kind: 'update',
    runtimeId,
    patch,
    expected
  })
  if (!updated) {
    throw new Error(`Ephemeral VM runtime changed before updating: ${runtimeId}`)
  }
  return updated
}
