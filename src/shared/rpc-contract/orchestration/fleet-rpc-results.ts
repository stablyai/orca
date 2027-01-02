import type { RunsOnChoice } from '../../automations/automation-runs-on'
import type {
  FederationDispatchLease,
  FederationServerLease
} from '../../orchestration/federation/federation-lease-contract'
import type {
  HostComputerUse,
  HostFleetRoleResult
} from '../../orchestration/hosts/host-fleet-role-contract'
import type { HostJob, HostJobShow } from '../../orchestration/hosts/host-job-contract'
import type { HostPool, HostPoolListResult } from '../../orchestration/hosts/host-pool-contract'
import type {
  HostListResult,
  HostRemoveResult
} from '../../orchestration/hosts/host-registry-contract'
import type { SpreadAssignment } from '../../orchestration/hosts/spread-planner'
import type { WorkerTransfer } from '../../orchestration/transfer/worker-transfer-contract'

export type HostRepoLinkRow = { environmentId: string; hostRepo: string; checkoutPath: string }

export type ServerLeaseListResult = {
  servers: {
    environmentId: string
    name: string
    lease: FederationServerLease | null
    dispatchCount: number
    /** Absent from runtimes that predate the work counts. */
    watched?: boolean
    workers?: number
    /** Null when the server did not answer. */
    terminals?: number | null
  }[]
  dispatches: FederationDispatchLease[]
}

export type WorkspaceMoveReceipt = {
  moved: boolean
  /** True for a dry run: the target was checked and nothing moved. */
  checked: boolean
  taskId: string | null
  to: string
  kind: 'worktree' | 'folder'
  /** The workspace on the target; null for a dry run. */
  worktreeId: string | null
  path: string | null
  branch: string | null
  chats: { moved: number; failed: string[] }
  terminals: number
  /** The workspace was removed from its source once the target opened it. */
  sourceRemoved: boolean
  warnings: string[]
}

/** A transfer shown, or, for a worker on a paired server, the request sent home to its coordinator. */
export type WorkerTransferReply =
  | (WorkerTransfer & { reviewPath?: string | null; skipped?: string[] })
  | { queued: true; dispatch: string; messageId: string }

type ServerLeaseReply = { lease: FederationServerLease }
type ComputerUseOfferReply = { offered: boolean; computerUse: HostComputerUse }

/** Fleet hosts, pools, jobs, leases and moves: RpcResultByMethod's part for the worker fleet. */
export type FleetRpcResults = {
  'orchestration.dispatchLeaseResolve': { resolved: boolean; lease: FederationDispatchLease | null }
  'orchestration.fleetComputerUseOffer': ComputerUseOfferReply
  'orchestration.fleetHostStopWorker': HostFleetRoleResult
  'orchestration.fleetHostUseAsWorker': HostFleetRoleResult
  'orchestration.hostList': HostListResult
  'orchestration.hostRemove': HostRemoveResult
  'orchestration.hostRepoLink': { links: HostRepoLinkRow[] }
  'orchestration.hostRepoLinks': { links: HostRepoLinkRow[] }
  'orchestration.jobList': { jobs: HostJob[] }
  'orchestration.jobShow': HostJobShow
  'orchestration.jobStart': HostJobShow
  'orchestration.poolList': HostPoolListResult
  'orchestration.poolRemove': { removed: string; destroyed: number }
  'orchestration.poolSet': HostPool
  'orchestration.projectLimitList': {
    projects: { projectKey: string; maxWorkers: number; running: number }[]
  }
  'orchestration.runsOnChoices': { fleetOn: boolean; choices: RunsOnChoice[] }
  'orchestration.serverLeaseConfirmLost': ServerLeaseReply
  /** Null when the host had no lease to end. */
  'orchestration.serverLeaseLeave': { lease: FederationServerLease | null }
  'orchestration.serverLeaseList': ServerLeaseListResult
  'orchestration.serverLeaseSetAway': ServerLeaseReply
  'orchestration.spreadPlan': {
    on: string
    sweptAt: string
    assignments: SpreadAssignment[]
    notes: string[]
  }
  'orchestration.workerMoveCancel': { cancelled: true; dispatchId: string; to: string }
  'orchestration.workerSendFiles': WorkerTransferReply
  'orchestration.workerShare': WorkerTransferReply
  'orchestration.workerTransferList': { transfers: WorkerTransfer[] }
  'orchestration.workspaceMove': WorkspaceMoveReceipt
}
