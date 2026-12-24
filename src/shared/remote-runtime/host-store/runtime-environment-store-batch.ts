import { executeEnvironmentStoreCommand } from './runtime-environment-store-command'
import {
  withEnvironmentStoreObservation,
  invalidateEnvironmentStoreObservation
} from './runtime-environment-store-observation'
import { environmentStoreWriteCount } from './runtime-environment-store-file'
import { EnvironmentStoreConflictError } from './runtime-environment-store-records'
import type { executeEphemeralVmRuntimeMutation } from '../ephemeral-vm-store/ephemeral-vm-runtime-store-command'
import type {
  EnvironmentStoreCommand,
  EnvironmentStoreError,
  EnvironmentStoreRequest,
  EnvironmentStoreResponse,
  EnvironmentStoreSuccess
} from './runtime-environment-store-worker-protocol'

const MAX_CONFLICT_RETRIES = 3

/** Reruns the whole command, so its change and its checks apply to what the other process saved. */
function executeRetryingConflicts(command: EnvironmentStoreCommand): EnvironmentStoreSuccess {
  for (let retries = 0; ; retries++) {
    try {
      return executeEnvironmentStoreCommand(command)
    } catch (error) {
      if (!(error instanceof EnvironmentStoreConflictError) || retries === MAX_CONFLICT_RETRIES) {
        throw error
      }
      invalidateEnvironmentStoreObservation()
    }
  }
}

export function runEnvironmentStoreBatch(
  request: EnvironmentStoreRequest,
  mutateVmRuntime?: typeof executeEphemeralVmRuntimeMutation
): EnvironmentStoreResponse {
  const response: EnvironmentStoreResponse = withEnvironmentStoreObservation(
    () => ({
      kind: 'response',
      id: request.id,
      writes: 0,
      results: request.commands.map((command) => {
        try {
          if (command.operation === 'mutateEphemeralVmRuntime' && mutateVmRuntime) {
            return {
              ok: true as const,
              result: { operation: command.operation, value: mutateVmRuntime(...command.args) }
            }
          }
          return { ok: true as const, result: executeRetryingConflicts(command) }
        } catch (cause) {
          invalidateEnvironmentStoreObservation()
          const error = cause instanceof Error ? cause : new Error(String(cause))
          const fields: Partial<EnvironmentStoreError> = error
          return {
            ok: false as const,
            error: {
              name: error.name,
              message: error.message,
              ...(fields.code ? { code: fields.code } : {}),
              ...(fields.pairingFailure ? { pairingFailure: fields.pairingFailure } : {})
            }
          }
        }
      })
    }),
    request.servingWsl
  )
  response.writes = environmentStoreWriteCount()
  return response
}
