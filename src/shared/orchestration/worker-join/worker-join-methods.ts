/** RPC method names of worker join. All are owner-only on the coordinator (localOnly, workspace)
 *  and refused while the worker fleet is off; only the tunnel handshake is reachable unpaired. */
export const WORKER_JOIN_METHODS = {
  /** {kind, pool?, label?, trust?, ttlSeconds?} -> WorkerJoinLinkCreateResult */
  linkCreate: 'orchestration.workerJoinLinkCreate',
  /** {} -> WorkerJoinLinkListResult */
  linkList: 'orchestration.workerJoinLinkList',
  /** {id} -> { revoked: boolean } */
  linkRevoke: 'orchestration.workerJoinLinkRevoke',
  /** {} -> JoinedWorkerListResult */
  workerList: 'orchestration.joinedWorkerList',
  /** {host} -> drains, unpairs, revokes the tunnel credential, retires the installation. */
  workerRemove: 'orchestration.joinedWorkerRemove',
  /** {pool: JoinablePoolInput} -> JoinablePoolDetails (W3) */
  poolCreate: 'orchestration.joinablePoolCreate',
  /** {} -> JoinablePoolListResult (W3) */
  poolList: 'orchestration.joinablePoolList',
  /** {pool} -> revokes its links, drains and retires its members (W3) */
  poolDelete: 'orchestration.joinablePoolDelete',
  /** {pool} -> JoinablePoolBundle: mints a fresh pool link into join-secret.yaml (W3) */
  poolBundle: 'orchestration.joinablePoolBundle',
  /** {} -> { workerImage: WorkerImage | null, coordinatorVersion } */
  workerImageGet: 'orchestration.workerImageGet',
  /** {image, version?} -> { workerImage }; null image clears it */
  workerImageSet: 'orchestration.workerImageSet',
  /** {ref, version} | {ref: null} -> the worker image status, with workerChart */
  workerChartSet: 'orchestration.workerChartSet',
  /** {pool} -> JoinablePoolInstallCommand: mints a pool link into one helm command */
  poolInstallCommand: 'orchestration.joinablePoolInstallCommand',
  /** {pool: JoinablePoolInput} -> JoinablePoolDetails: manager settings apply now, chart values need helm */
  poolUpdate: 'orchestration.joinablePoolUpdate',
  /** {pool} -> JoinablePoolInstallCommand: `helm upgrade --reuse-values` with the changed chart values */
  poolUpgradeCommand: 'orchestration.joinablePoolUpgradeCommand',
  /** Pool manager, called by its coordinator: PoolManagerSyncParams -> PoolManagerSyncResult */
  managerSync: 'orchestration.poolManagerSync',
  /** {pool} -> JoinablePoolValues: chart values for a Secret you manage; no link minted */
  poolValues: 'orchestration.joinablePoolValues',
  /** Worker machine, local CLI: {link} -> { started, reason? }; the link never goes on argv. */
  localJoin: 'orchestration.workerJoinLocal',
  /** Worker machine, local CLI: {} -> { left } */
  localLeave: 'orchestration.workerLeaveLocal'
} as const

/** Error codes the UI words. */
export const WORKER_JOIN_ERROR_CODES = {
  linkInvalid: 'join_link_invalid',
  linkExpired: 'join_link_expired',
  linkRevoked: 'join_link_revoked',
  linkUsed: 'join_link_used',
  poolFull: 'join_pool_full',
  poolUnknown: 'join_pool_unknown',
  poolNotOnDemand: 'join_pool_not_on_demand',
  installationRetired: 'join_installation_retired',
  installationActive: 'join_installation_active',
  roleWorker: 'role_worker',
  publicAddress: 'join_public_address'
} as const
