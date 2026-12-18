// RPC contracts for owner-only two-phase cross-computer bot migration (`bots.move.*`).
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { RuntimeHostDescriptorSchema } from '../remote-runtime/host-status/runtime-host-descriptor'
import {
  BOT_MIGRATION_MAX_CHUNK_BASE64_CHARS,
  BOT_MIGRATION_MAX_WORKSPACES,
  BotMigrationManifestSchema,
  type BotMigrationCollisionSummary,
  type BotMigrationHostSummary,
  type BotMigrationQuiescenceBlocker,
  type BotMigrationSetupChecklist,
  type BotMigrationWorkspaceLink
} from '../bots/bot-migration'
import { BOT_NAME_MAX_LENGTH, BotNameSchema } from '../bot-types'
import { OptionalBoolean, OptionalString, requiredString } from './rpc-param-primitives'

const InstallationId = RuntimeHostDescriptorSchema.shape.installationId
const Sha256Hex = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))

export const BotMoveWorkspaceResolutionInputSchema = lazyZodSchema(() =>
  z.object({
    sourceWorkspaceId: requiredString('Missing source workspace id'),
    action: z.enum(['attach', 'detach']),
    targetWorkspaceId: OptionalString
  })
)
export type BotMoveWorkspaceResolutionInput = z.infer<typeof BotMoveWorkspaceResolutionInputSchema>

export const BotMovePreflight = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id')
  })
)
export type BotMovePreflightParams = z.infer<typeof BotMovePreflight>

export type BotMovePreflightResult = {
  host: BotMigrationHostSummary
  bot: {
    id: string
    name: string
    agent: string
    paused: boolean
    projectId: string | null
    skillProjects: string[]
    hasGitHub: boolean
    hasGoogle: boolean
    slackCount: number
    linearCount: number
    discordCount: number
    telegramCount: number
    larkCount: number
    hostMcpServerNames: string[]
    hasProjectSecretGrants: boolean
  }
  activeMove: BotMoveHostJournalView | null
  quiescenceBlockers: BotMigrationQuiescenceBlocker[]
  linkedWorkspaces: BotMigrationWorkspaceLink[]
  unsafeHomeEntries: { relativePath: string; reason: string }[]
}

export const BotMovePrepare = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id'),
    moveId: z.uuid(),
    destinationInstallationId: InstallationId,
    destinationComputerName: z.string().trim().min(1, 'Missing destination computer name').max(256),
    stopActiveWork: OptionalBoolean
  })
)
export type BotMovePrepareParams = z.infer<typeof BotMovePrepare>

export const BotMoveSnapshot = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id'),
    moveId: z.uuid()
  })
)
export type BotMoveSnapshotParams = z.infer<typeof BotMoveSnapshot>

export const BotMoveReadChunk = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id'),
    moveId: z.uuid(),
    chunkId: z.string().trim().min(1, 'Missing chunk id').max(512)
  })
)
export type BotMoveReadChunkParams = z.infer<typeof BotMoveReadChunk>

export type BotMoveChunkPayload = {
  moveId: string
  chunkId: string
  sha256: string
  bytes: number
  dataBase64: string
}

export const BotMoveStage = lazyZodSchema(() =>
  z.strictObject({
    manifest: BotMigrationManifestSchema,
    manifestDigest: Sha256Hex,
    destinationName: BotNameSchema.optional(),
    allowIdRemap: OptionalBoolean,
    workspaceResolutions: z
      .array(BotMoveWorkspaceResolutionInputSchema)
      .max(BOT_MIGRATION_MAX_WORKSPACES)
      .optional()
  })
)
export type BotMoveStageParams = z.infer<typeof BotMoveStage>

export type BotMoveStageResult = {
  moveId: string
  manifestDigest: string
  transferToken: string
  expiresAt: number
  destinationBotId: string
  destinationName: string
  destinationHost: BotMigrationHostSummary
  collisions: BotMigrationCollisionSummary
  checklist: BotMigrationSetupChecklist
  workspaceCandidates: {
    sourceWorkspaceId: string
    sourceName: string
    repoRemoteIdentity: string | null
    matchedTargets: {
      workspaceId: string
      name: string
      kind: 'worktree' | 'folder'
      repoRemoteIdentity: string | null
    }[]
  }[]
  missingChunks: string[]
  state: 'staged' | 'confirming' | 'completed'
}

export const BotMoveStageChunk = lazyZodSchema(() =>
  z.strictObject({
    transferToken: requiredString('Missing transfer token'),
    moveId: z.uuid(),
    chunkId: z.string().trim().min(1, 'Missing chunk id').max(512),
    sha256: Sha256Hex,
    dataBase64: z.string().max(BOT_MIGRATION_MAX_CHUNK_BASE64_CHARS)
  })
)
export type BotMoveStageChunkParams = z.infer<typeof BotMoveStageChunk>

export const BotMoveVerify = lazyZodSchema(() =>
  z.strictObject({
    transferToken: requiredString('Missing transfer token'),
    moveId: z.uuid(),
    manifestDigest: Sha256Hex,
    workspaceResolutions: z
      .array(BotMoveWorkspaceResolutionInputSchema)
      .max(BOT_MIGRATION_MAX_WORKSPACES)
      .optional()
  })
)
export type BotMoveVerifyParams = z.infer<typeof BotMoveVerify>

export const BotMoveConfirm = lazyZodSchema(() =>
  z.strictObject({
    transferToken: requiredString('Missing transfer token'),
    moveId: z.uuid(),
    manifestDigest: Sha256Hex,
    destinationName: BotNameSchema.optional(),
    allowIdRemap: OptionalBoolean,
    workspaceResolutions: z
      .array(BotMoveWorkspaceResolutionInputSchema)
      .max(BOT_MIGRATION_MAX_WORKSPACES)
      .optional()
  })
)
export type BotMoveConfirmParams = z.infer<typeof BotMoveConfirm>

export type BotMoveDestinationReceipt = {
  moveId: string
  manifestDigest: string
  sourceBotId: string
  sourceInstallationId: string
  destinationBotId: string
  destinationBotName: string
  destinationInstallationId: string
  state: 'confirming' | 'completed'
  committedAt: number
  checklist: BotMigrationSetupChecklist
}

export const BotMoveFinalize = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id'),
    moveId: z.uuid(),
    manifestDigest: Sha256Hex,
    destinationBotId: requiredString('Missing destination bot id'),
    destinationInstallationId: InstallationId,
    destinationComputerName: z.string().trim().min(1, 'Missing destination computer name').max(256),
    committedAt: z.number().int().nonnegative()
  })
)
export type BotMoveFinalizeParams = z.infer<typeof BotMoveFinalize>

export const BotMoveActivate = lazyZodSchema(() =>
  z.strictObject({
    transferToken: requiredString('Missing transfer token'),
    moveId: z.uuid(),
    manifestDigest: Sha256Hex,
    sourceRetiredAt: z.number().int().nonnegative()
  })
)
export type BotMoveActivateParams = z.infer<typeof BotMoveActivate>

export const BotMoveAbort = lazyZodSchema(() =>
  z.strictObject({
    moveId: z.uuid(),
    botId: OptionalString,
    transferToken: OptionalString,
    reason: z.string().max(512).optional()
  })
)
export type BotMoveAbortParams = z.infer<typeof BotMoveAbort>

export const BotMoveState = lazyZodSchema(() =>
  z.strictObject({
    moveId: z.uuid().optional(),
    botId: OptionalString
  })
)
export type BotMoveStateParams = z.infer<typeof BotMoveState>

export const BotMoveReclaimToken = lazyZodSchema(() =>
  z.strictObject({
    moveId: z.uuid(),
    sourceInstallationId: InstallationId
  })
)
export type BotMoveReclaimTokenParams = z.infer<typeof BotMoveReclaimToken>

export type BotMoveHostJournalView = {
  role: 'source' | 'destination'
  moveId: string
  phase:
    | 'paused-moving'
    | 'snapshot-ready'
    | 'moved'
    | 'staged'
    | 'confirming'
    | 'completed'
    | 'aborted'
    | 'uncertain'
  sourceBotId: string
  destinationBotId: string | null
  sourceInstallationId: string
  destinationInstallationId: string
  peerComputerName: string
  manifestDigest?: string
  transferToken?: string
  startedAt: number
  updatedAt: number
  committedAt?: number
  retiredAt?: number
  error?: string
}

export const BotMoveDismissChecklist = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id')
  })
)

export const BotMoveDeleteMovedSource = lazyZodSchema(() =>
  z.strictObject({
    botId: requiredString('Missing bot id'),
    confirmBotName: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH)
  })
)

export const BOT_MOVE_METHOD_NAMES = [
  'bots.move.preflight',
  'bots.move.prepare',
  'bots.move.snapshot',
  'bots.move.readChunk',
  'bots.move.stage',
  'bots.move.stageChunk',
  'bots.move.verify',
  'bots.move.confirm',
  'bots.move.finalize',
  'bots.move.activate',
  'bots.move.abort',
  'bots.move.state',
  'bots.move.reclaimToken',
  'bots.move.dismissChecklist',
  'bots.move.deleteMovedSource'
] as const
