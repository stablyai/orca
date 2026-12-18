// Shared schema, safety rules, workspace inventory matching, and setup checklist for bot moves.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { serializeOrcadMigrationValue } from '../orcad-migration/orcad-migration-manifest'
import { BotMemoryHistoryRowSchema } from './bot-memory-history'

export const BOT_MIGRATION_FORMAT_VERSION = 1 as const
export const BOT_MIGRATION_CHUNK_BYTES = 256 * 1024
export const BOT_MIGRATION_MAX_HOME_FILES = 4_000
export const BOT_MIGRATION_MAX_HOME_FILE_BYTES = 25 * 1024 * 1024
export const BOT_MIGRATION_MAX_TOTAL_HOME_BYTES = 256 * 1024 * 1024
export const BOT_MIGRATION_MAX_CHATS = 1_000
export const BOT_MIGRATION_MAX_ITEMS = 10_000
export const BOT_MIGRATION_MAX_ITEM_EVENTS = 50_000
export const BOT_MIGRATION_MAX_WORK_RECORDS = 10_000
export const BOT_MIGRATION_MAX_AUTOMATIONS = 500
export const BOT_MIGRATION_MAX_AUTOMATION_RUNS = 5_000
export const BOT_MIGRATION_MAX_ATTACHMENTS = 5_000
export const BOT_MIGRATION_MAX_WORKSPACES = 200
export const BOT_MIGRATION_MAX_CHUNK_BASE64_CHARS = 512 * 1024
export const BOT_MIGRATION_TRANSFER_TTL_MS = 30 * 60 * 1000
export const BOT_MIGRATION_COMPUTER_MOVED_PRESENTATION = 'computer-moved' as const

export const BotMigrationPhaseSchema = lazyZodSchema(() =>
  z.enum(['paused-moving', 'confirming', 'moved', 'moved-here', 'uncertain'])
)
export type BotMigrationPhase = z.infer<typeof BotMigrationPhaseSchema>

export const BotMigrationWorkspaceLinkSchema = lazyZodSchema(() =>
  z.object({
    sourceWorkspaceId: z.string().min(1).max(256),
    sourceKind: z.enum(['worktree', 'folder', 'handed-paired']),
    name: z.string().min(1).max(256),
    /** Canonical remote identity (e.g. github.com/org/repo); primary safe match key across hosts. */
    repoRemoteIdentity: z.string().max(512).nullable(),
    sourceHostLabel: z.string().min(1).max(256),
    branchHint: z.string().max(256).nullable().optional(),
    /** Explicit source workspace key if needed for provenance reference; never auto-adopted as path. */
    relativeSubpath: z.string().max(512).nullable().optional(),
    status: z.enum(['attached', 'detached']).optional(),
    targetWorkspaceId: z.string().max(256).nullable().optional(),
    targetName: z.string().max(256).nullable().optional()
  })
)
export type BotMigrationWorkspaceLink = z.infer<typeof BotMigrationWorkspaceLinkSchema>

export const BotMigrationSetupChecklistItemSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum([
      'agent-sign-in',
      'connector-sign-in',
      'github-sign-in',
      'mcp-servers',
      'local-secrets',
      'workspaces',
      'project-binding',
      'automations-disabled',
      'fresh-chat-sessions',
      'running-processes'
    ]),
    title: z.string().min(1).max(256),
    detail: z.string().min(1).max(1024),
    required: z.boolean()
  })
)
export type BotMigrationSetupChecklistItem = z.infer<typeof BotMigrationSetupChecklistItemSchema>

export const BotMigrationSetupChecklistSchema = lazyZodSchema(() =>
  z.object({
    items: z.array(BotMigrationSetupChecklistItemSchema).max(64),
    missingProjectId: z.string().max(256).nullable().optional(),
    missingSkillProjectIds: z.array(z.string().min(1).max(256)).max(128).optional(),
    disabledAutomationCount: z.number().int().nonnegative(),
    disabledWithReason: z
      .array(
        z.object({ id: z.string().min(1), name: z.string().min(1), reason: z.string().min(1) })
      )
      .max(BOT_MIGRATION_MAX_AUTOMATIONS),
    workspacesNeedingRelink: z
      .array(BotMigrationWorkspaceLinkSchema)
      .max(BOT_MIGRATION_MAX_WORKSPACES)
  })
)
export type BotMigrationSetupChecklist = z.infer<typeof BotMigrationSetupChecklistSchema>

export const BotMigrationRecordSchema = lazyZodSchema(() =>
  z.object({
    phase: BotMigrationPhaseSchema,
    moveId: z.string().min(1).max(256),
    peerInstallationId: z.string().min(1).max(256),
    peerComputerName: z.string().min(1).max(256),
    sourceBotId: z.string().min(1).max(256),
    destinationBotId: z.string().min(1).max(256),
    sourceWasPaused: z.boolean().optional(),
    startedAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    completedAt: z.number().int().nonnegative().optional(),
    checklistDismissedAt: z.number().int().nonnegative().optional(),
    checklist: BotMigrationSetupChecklistSchema.optional().catch(undefined),
    error: z.string().max(1024).optional()
  })
)
export type BotMigrationRecord = z.infer<typeof BotMigrationRecordSchema>

export const BotMigrationHomeFileEntrySchema = lazyZodSchema(() =>
  z.object({
    relativePath: z.string().min(1).max(1024),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    mtimeMs: z.number().nonnegative()
  })
)
export type BotMigrationHomeFileEntry = z.infer<typeof BotMigrationHomeFileEntrySchema>

export const BotMigrationChunkEntrySchema = lazyZodSchema(() =>
  z.object({
    chunkId: z.string().min(1).max(512),
    kind: z.enum(['home-file', 'attachment', 'avatar', 'journal', 'items', 'work']),
    relativePath: z.string().max(1024).optional(),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
export type BotMigrationChunkEntry = z.infer<typeof BotMigrationChunkEntrySchema>

export const BotMigrationQuiescenceBlockerSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum([
      'active-turn',
      'queued-turn',
      'running-worker',
      'active-automation',
      'look-around',
      'tidy-up'
    ]),
    id: z.string().min(1).max(512),
    label: z.string().min(1).max(256)
  })
)
export type BotMigrationQuiescenceBlocker = z.infer<typeof BotMigrationQuiescenceBlockerSchema>

export const BotMigrationCollisionSummarySchema = lazyZodSchema(() =>
  z.object({
    botIdTaken: z.boolean(),
    botNameTaken: z.boolean(),
    collidingChatIds: z.array(z.string().min(1)).max(BOT_MIGRATION_MAX_CHATS),
    remappedChatIds: z.record(z.string(), z.string()),
    collidingItemUids: z.array(z.string().min(1)).max(BOT_MIGRATION_MAX_ITEMS),
    collidingAutomationIds: z.array(z.string().min(1)).max(BOT_MIGRATION_MAX_AUTOMATIONS)
  })
)
export type BotMigrationCollisionSummary = z.infer<typeof BotMigrationCollisionSummarySchema>

export const BotMigrationHostSummarySchema = lazyZodSchema(() =>
  z.object({
    installationId: z.string().min(1).max(256),
    computerName: z.string().min(1).max(256),
    accountUserId: z.string().min(1).max(256).nullable(),
    platform: z.string().min(1).max(64),
    timezone: z.string().min(1).max(128)
  })
)
export type BotMigrationHostSummary = z.infer<typeof BotMigrationHostSummarySchema>

export const BotMigrationManifestSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(BOT_MIGRATION_FORMAT_VERSION),
    moveId: z.string().min(1).max(256),
    exportedAt: z.number().int().nonnegative(),
    source: BotMigrationHostSummarySchema,
    destination: z.object({
      installationId: z.string().min(1).max(256),
      computerName: z.string().min(1).max(256)
    }),
    sourceBot: z.record(z.string(), z.unknown()),
    sourceWasPaused: z.boolean(),
    homeFiles: z.array(BotMigrationHomeFileEntrySchema).max(BOT_MIGRATION_MAX_HOME_FILES),
    hasAvatarPng: z.boolean(),
    memoryHistory: z.array(BotMemoryHistoryRowSchema).max(10_000),
    lookAroundState: z.unknown().nullable(),
    sourceChatIds: z.array(z.string().min(1)).max(BOT_MIGRATION_MAX_CHATS),
    attachmentCount: z.number().int().nonnegative(),
    itemCount: z.number().int().nonnegative(),
    itemEventCount: z.number().int().nonnegative(),
    workRecordCount: z.number().int().nonnegative(),
    automations: z.array(z.record(z.string(), z.unknown())).max(BOT_MIGRATION_MAX_AUTOMATIONS),
    automationRuns: z
      .array(z.record(z.string(), z.unknown()))
      .max(BOT_MIGRATION_MAX_AUTOMATION_RUNS),
    linkedWorkspaces: z.array(BotMigrationWorkspaceLinkSchema).max(BOT_MIGRATION_MAX_WORKSPACES),
    chunks: z.array(BotMigrationChunkEntrySchema),
    totalPayloadBytes: z.number().int().nonnegative()
  })
)
export type BotMigrationManifest = z.infer<typeof BotMigrationManifestSchema>

export type BotMigrationManifestUnsigned = BotMigrationManifest

export function botMigrationManifestHashInput(manifest: BotMigrationManifest): string {
  return serializeOrcadMigrationValue(manifest)
}

export {
  BOT_MIGRATION_MAX_PATH_DEPTH,
  classifyBotHomeMigrationPath,
  normalizeBotRepoRemoteIdentity,
  type BotHomeMigrationPathVerdict
} from './bot-migration-paths'
export {
  buildBotMigrationSetupChecklist,
  type BotSetupChecklistInputs
} from './bot-migration-checklist'
