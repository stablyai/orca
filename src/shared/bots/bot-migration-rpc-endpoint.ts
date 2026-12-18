// Typed RPC endpoint contract and coordinator outcome types for cross-computer bot migration.
import type {
  BotMigrationHostSummary,
  BotMigrationManifest,
  BotMigrationQuiescenceBlocker
} from './bot-migration'
import type {
  BotMoveAbortParams,
  BotMoveActivateParams,
  BotMoveChunkPayload,
  BotMoveConfirmParams,
  BotMoveDestinationReceipt,
  BotMoveFinalizeParams,
  BotMoveHostJournalView,
  BotMovePreflightParams,
  BotMovePreflightResult,
  BotMovePrepareParams,
  BotMoveReadChunkParams,
  BotMoveReclaimTokenParams,
  BotMoveSnapshotParams,
  BotMoveStageChunkParams,
  BotMoveStageParams,
  BotMoveStageResult,
  BotMoveStateParams,
  BotMoveVerifyParams
} from '../rpc-contract/bots-move-params'

export type BotMoveRpcEndpoint = {
  preflight(params: BotMovePreflightParams): Promise<BotMovePreflightResult>
  prepare(params: BotMovePrepareParams): Promise<{
    moveId: string
    quiescenceBlockers: BotMigrationQuiescenceBlocker[]
  }>
  snapshot(
    params: BotMoveSnapshotParams
  ): Promise<{ manifest: BotMigrationManifest; manifestDigest: string }>
  readChunk(params: BotMoveReadChunkParams): Promise<BotMoveChunkPayload>
  stage(params: BotMoveStageParams): Promise<BotMoveStageResult>
  stageChunk(
    params: BotMoveStageChunkParams
  ): Promise<{ received: true; chunkId: string; remaining: number }>
  verify(params: BotMoveVerifyParams): Promise<BotMoveStageResult>
  confirm(params: BotMoveConfirmParams): Promise<BotMoveDestinationReceipt>
  finalize(params: BotMoveFinalizeParams): Promise<{ retiredAt: number }>
  activate(params: BotMoveActivateParams): Promise<BotMoveDestinationReceipt>
  abort(params: BotMoveAbortParams): Promise<unknown>
  state(
    params: BotMoveStateParams
  ): Promise<{ host: BotMigrationHostSummary; entries: BotMoveHostJournalView[] }>
  reclaimToken(params: BotMoveReclaimTokenParams): Promise<{ transferToken: string }>
}

export type BotMoveStageOutcome =
  | {
      kind: 'blocked-active-work'
      blockers: BotMigrationQuiescenceBlocker[]
      preflight: BotMovePreflightResult
    }
  | {
      kind: 'staged'
      moveId: string
      manifestDigest: string
      transferToken: string
      preflight: BotMovePreflightResult
      stageResult: BotMoveStageResult
    }

export type BotMoveConfirmOutcome = {
  kind: 'completed'
  moveId: string
  receipt: BotMoveDestinationReceipt
  retiredAt: number
}

export class BotMoveUncertainFinalizationError extends Error {
  readonly moveId: string
  readonly stage: 'after-confirm' | 'after-finalize'
  readonly destinationBotId: string
  constructor(
    message: string,
    args: { moveId: string; stage: 'after-confirm' | 'after-finalize'; destinationBotId: string }
  ) {
    super(message)
    this.name = 'BotMoveUncertainFinalizationError'
    this.moveId = args.moveId
    this.stage = args.stage
    this.destinationBotId = args.destinationBotId
  }
}
