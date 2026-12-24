import { assertEphemeralVmRuntimeCheckoutModeCanPersist } from './ephemeral-vm-runtime-feature-store'
import {
  listEphemeralVmRuntimes,
  removeEphemeralVmRuntime,
  updateEphemeralVmRuntimeStatus,
  upsertEphemeralVmRuntime,
  upsertEphemeralVmRuntimeRollbackRecovery
} from './ephemeral-vm-runtime-store'
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmRuntimeStatusPatch
} from './ephemeral-vm-runtimes'

export type EphemeralVmRuntimeMutation =
  | { kind: 'migrateLegacy' }
  | { kind: 'begin' | 'upsert' | 'recover'; record: EphemeralVmRuntimeRecord }
  | {
      kind: 'update'
      runtimeId: string
      patch: EphemeralVmRuntimeStatusPatch
      expected?: Partial<Pick<EphemeralVmRuntimeRecord, 'status' | 'workspaceId'>>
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
    case 'begin': {
      const { record } = mutation
      const checkoutMode = record.recipe?.checkoutMode
      if (checkoutMode) {
        assertEphemeralVmRuntimeCheckoutModeCanPersist(userDataPath, {
          id: record.id,
          recipeId: record.recipeId,
          createdAt: record.createdAt,
          checkoutMode
        })
      }
      return upsertEphemeralVmRuntime(userDataPath, record)
    }
    case 'upsert':
      return upsertEphemeralVmRuntime(userDataPath, mutation.record)
    case 'recover':
      upsertEphemeralVmRuntimeRollbackRecovery(userDataPath, mutation.record)
      return mutation.record
    case 'update': {
      if (mutation.expected) {
        const runtime = findRuntime(userDataPath, mutation.runtimeId)
        const { status, workspaceId } = mutation.expected
        if (
          !runtime ||
          (status !== undefined && runtime.status !== status) ||
          (workspaceId !== undefined && runtime.workspaceId !== workspaceId)
        ) {
          return undefined
        }
      }
      return updateEphemeralVmRuntimeStatus(userDataPath, mutation.runtimeId, mutation.patch)
    }
    case 'attach': {
      const runtime = findRuntime(userDataPath, mutation.runtimeId)
      if (!runtime) {
        throw new Error(`Unknown ephemeral VM runtime: ${mutation.runtimeId}`)
      }
      if (!runtime.recipeResult) {
        throw new Error(`Ephemeral VM runtime never finished provisioning: ${mutation.runtimeId}`)
      }
      if (['cleanup_pending', 'cleanup_failed', 'cleaned'].includes(runtime.status)) {
        throw new Error(`Cannot attach cleaned ephemeral VM runtime: ${mutation.runtimeId}`)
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
