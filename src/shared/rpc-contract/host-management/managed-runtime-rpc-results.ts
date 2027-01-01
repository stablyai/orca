import type {
  ManagedRuntimeInstallState,
  ManagedRuntimeOperation
} from '../../agent-launch/installation/managed-runtime-install'

export type ManagedRuntimeRpcResults = {
  'managedRuntime.cancel': ManagedRuntimeOperation | null
  'managedRuntime.install': ManagedRuntimeInstallState
  'managedRuntime.remove': ManagedRuntimeInstallState
  'managedRuntime.unsubscribe': { unsubscribed: boolean }
}
