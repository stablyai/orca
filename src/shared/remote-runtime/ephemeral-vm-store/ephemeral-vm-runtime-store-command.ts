import { assertEphemeralVmRuntimeFeaturesCanPersist } from './ephemeral-vm-runtime-feature-store'
import {
  listEphemeralVmRuntimes,
  removeEphemeralVmRuntime,
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime,
  upsertEphemeralVmRuntimeRollbackRecovery
} from './ephemeral-vm-runtime-store'
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmRuntimeStatusPatch,
  EphemeralVmRuntimeUpdateGuard
} from './ephemeral-vm-runtimes'

export type EphemeralVmRuntimeMutation =
  | { kind: 'migrateLegacy' }
  | { kind: 'begin' | 'upsert' | 'recover'; record: EphemeralVmRuntimeRecord }
  | {
      kind: 'recoverRecipeOptions'
      runtimeId: string
      createdAt: number
      options: NonNullable<EphemeralVmRuntimeRecord['recipeExecutionOptions']>
    }
  | {
      kind: 'update'
      runtimeId: string
      patch: EphemeralVmRuntimeStatusPatch
      expected?: EphemeralVmRuntimeUpdateGuard
    }
  | { kind: 'attach'; runtimeId: string; workspaceId: string }
  | { kind: 'forget' | 'discardDestroyed'; runtimeId: string }

/** The environment store worker owns these read-modify-write transactions alongside host records. */
export function executeEphemeralVmRuntimeMutation(
  userDataPath: string,
  mutation: EphemeralVmRuntimeMutation
): EphemeralVmRuntimeRecord | undefined {
  switch (mutation.kind) {
    case 'migrateLegacy':
      listEphemeralVmRuntimes(userDataPath, 'migrate-legacy')
      return undefined
    case 'begin':
      assertEphemeralVmRuntimeFeaturesCanPersist(userDataPath, mutation.record)
      return upsertEphemeralVmRuntime(userDataPath, mutation.record)
    case 'upsert':
      return upsertEphemeralVmRuntime(userDataPath, mutation.record)
    case 'recover':
      upsertEphemeralVmRuntimeRollbackRecovery(userDataPath, mutation.record)
      return mutation.record
    case 'recoverRecipeOptions': {
      const runtime = findRuntime(userDataPath, mutation.runtimeId)
      if (!runtime?.recipe || runtime.createdAt !== mutation.createdAt) {
        return undefined
      }
      return runtime.recipeExecutionOptions
        ? runtime
        : updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
            recipeExecutionOptions: mutation.options
          })
    }
    case 'update':
      return updateEphemeralVmRuntimeStatus(
        userDataPath,
        mutation.runtimeId,
        mutation.patch,
        mutation.expected
      )
    case 'attach': {
      const runtime = findRuntime(userDataPath, mutation.runtimeId)
      if (!runtime) {
        throw new Error(`Unknown ephemeral VM runtime: ${mutation.runtimeId}`)
      }
      if (!runtime.recipeResult) {
        throw new Error(`Ephemeral VM runtime never finished provisioning: ${mutation.runtimeId}`)
      }
      if (runtime.status !== 'running') {
        throw new Error(`Cannot attach VM runtime in state ${runtime.status}: ${runtime.id}`)
      }
      if (runtime.workspaceId && runtime.workspaceId !== mutation.workspaceId) {
        throw new Error('VM already belongs to a different workspace.')
      }
      return updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
        status: 'running',
        workspaceId: mutation.workspaceId
      })
    }
    case 'forget':
    case 'discardDestroyed': {
      const runtime = findRuntime(userDataPath, mutation.runtimeId)
      if (!runtime) {
        return undefined
      }
      if (
        mutation.kind === 'forget' &&
        (runtime.recipeResult || runtime.status === 'cleanup_pending')
      ) {
        throw new Error(`Ephemeral VM runtime must be destroyed, not removed: ${runtime.id}`)
      }
      return removeEphemeralVmRuntime(userDataPath, runtime.id)
    }
  }
}

function findRuntime(userDataPath: string, id: string): EphemeralVmRuntimeRecord | undefined {
  return listEphemeralVmRuntimes(userDataPath).find((runtime) => runtime.id === id)
}
