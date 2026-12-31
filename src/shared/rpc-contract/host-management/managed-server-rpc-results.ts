import type {
  OrcadManagedCancelStopResult,
  OrcadManagedDeployResult,
  OrcadManagedForgetResult,
  OrcadManagedRecoveryResult,
  OrcadManagedRollbackResult,
  OrcadManagedRuntimeStatus,
  OrcadManagedStopResult
} from '../../remote-runtime/orcad-lifecycle/orcad-managed-runtime'

export type ManagedServerRpcResults = {
  'managedServer.cancelStop': OrcadManagedCancelStopResult
  'managedServer.forget': OrcadManagedForgetResult
  'managedServer.recover': OrcadManagedRecoveryResult
  'managedServer.rollback': OrcadManagedRollbackResult
  'managedServer.status': OrcadManagedRuntimeStatus
  'managedServer.stop': OrcadManagedStopResult
  'managedServer.update': OrcadManagedDeployResult
}
