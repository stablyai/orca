import {
  toCleanupLastErrorFields,
  toLifecycleLastErrorFields
} from '../ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import {
  EphemeralVmRuntimeRecordSchema,
  type EphemeralVmRuntimeRecord,
  type EphemeralVmRuntimeStatusPatch
} from './ephemeral-vm-runtimes'

export function applyEphemeralVmRuntimeStatusPatch(
  existing: EphemeralVmRuntimeRecord,
  args: EphemeralVmRuntimeStatusPatch
): EphemeralVmRuntimeRecord {
  return EphemeralVmRuntimeRecordSchema.parse({
    ...existing,
    ...(args.status ? { status: args.status } : {}),
    ...(args.cleanupStatus ? { cleanupStatus: args.cleanupStatus } : {}),
    ...(args.cleanupLastAttemptAt !== undefined
      ? { cleanupLastAttemptAt: args.cleanupLastAttemptAt }
      : {}),
    ...(args.cleanupLastError === null || args.cleanupLastError
      ? toCleanupLastErrorFields(
          typeof args.cleanupLastError === 'string'
            ? { error: args.cleanupLastError }
            : args.cleanupLastError
        )
      : {}),
    ...toLifecycleLastErrorFields(args.lifecycleLastError),
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
    ...(args.workspaceName ? { workspaceName: args.workspaceName } : {}),
    // null explicitly clears the field (e.g. terminal cleanup); undefined leaves it unchanged.
    ...(args.connectionMode === null
      ? { connectionMode: undefined }
      : args.connectionMode
        ? { connectionMode: args.connectionMode }
        : {}),
    ...(args.runtimeEnvironmentId ? { runtimeEnvironmentId: args.runtimeEnvironmentId } : {}),
    ...(args.sshTargetId === null
      ? { sshTargetId: undefined }
      : args.sshTargetId
        ? { sshTargetId: args.sshTargetId }
        : {}),
    ...(args.recipeResult ? { recipeResult: args.recipeResult } : {}),
    ...(args.recipeExecutionOptions ? { recipeExecutionOptions: args.recipeExecutionOptions } : {}),
    updatedAt: args.updatedAt ?? Date.now()
  })
}
