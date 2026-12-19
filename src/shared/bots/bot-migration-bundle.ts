// Orca-to-Orca bot migration bundle: versioned, host-independent, secret-free representation of a
// bot's files, custom skills (including scripts), MCP tools config, automations, and open items.
import * as z from 'zod'
import { BOT_AGENTS } from '../bot-types'
import {
  BOT_TOOL_ENV_NAME_PATTERN,
  BOT_TOOL_HEADER_NAME_PATTERN,
  BOT_TOOL_NAME_PATTERN
} from '../bot-tools'
import { BOT_ITEM_OPEN_STATUSES } from './bot-items'
import { LOOK_AROUND_EVERY_CHOICES, LOOK_AROUND_FOCUS_MAX_LENGTH } from './bot-look-around'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export {
  BOT_MIGRATION_ORCA_OWNED_FILES,
  isAllowedMigrationFilePath,
  parseMigrationByteSize,
  sanitizeMigrationToolUrl,
  type BotMigrationImportReport,
  type BotMigrationSkippedEntry
} from './bot-migration-report'

export const BOT_MIGRATION_SCHEMA_VERSION = 1 as const
export const BOT_MIGRATION_BUNDLE_KIND = 'orca-bot-migration' as const

export const BOT_MIGRATION_MAX_FILES = 500
export const BOT_MIGRATION_MAX_FILE_BYTES = 2 * 1024 * 1024
export const BOT_MIGRATION_MAX_TOTAL_BYTES = 16 * 1024 * 1024

export const BOT_MIGRATION_TRANSCRIPT_PATH = 'memory/archive/migrated-home-chat.md' as const
export const BOT_MIGRATION_HANDOFF_PATH = 'memory/migration-handoff.md' as const
export const BOT_MIGRATION_STATE_PATH = '.orca/migration-handoff.json' as const

const SafeRelativePathSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine(
      (value) =>
        !value.startsWith('/') &&
        !value.startsWith('\\') &&
        !value.includes('\\') &&
        !value.includes('\0') &&
        !value.split('/').some((part) => part === '' || part === '.' || part === '..'),
      'Expected a normalized relative path inside the bot home'
    )
)

export const BotMigrationFileSchema = lazyZodSchema(() =>
  z.object({
    path: SafeRelativePathSchema,
    content: z.string(),
    encoding: z.enum(['utf8', 'base64']),
    executable: z.boolean().optional()
  })
)
export type BotMigrationFile = z.infer<typeof BotMigrationFileSchema>

export const BotMigrationToolSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      kind: z.literal('http'),
      name: z.string().regex(BOT_TOOL_NAME_PATTERN),
      url: z
        .string()
        .min(1)
        .max(2048)
        .refine((value) => {
          try {
            const parsed = new URL(value)
            return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          } catch {
            return false
          }
        }, 'must be a valid http(s) URL'),
      transport: z.literal('http').optional(),
      requiredHeaders: z.array(z.string().regex(BOT_TOOL_HEADER_NAME_PATTERN)).max(64)
    }),
    z.object({
      kind: z.literal('command'),
      name: z.string().regex(BOT_TOOL_NAME_PATTERN),
      command: z.string().min(1).max(1024),
      args: z.array(z.string().max(4096)).max(64),
      requiredEnv: z.array(z.string().regex(BOT_TOOL_ENV_NAME_PATTERN)).max(64)
    })
  ])
)
export type BotMigrationTool = z.infer<typeof BotMigrationToolSchema>

export const BotMigrationResultsTargetSchema = lazyZodSchema(() =>
  z.union([
    z.literal('chat'),
    z.literal('none'),
    z.literal('owner'),
    z.literal('thread'),
    z.object({
      kind: z.enum(['slack', 'linear']),
      label: z.string().max(200)
    })
  ])
)
export type BotMigrationResultsTarget = z.infer<typeof BotMigrationResultsTargetSchema>

export const BotMigrationAutomationSchema = lazyZodSchema(() =>
  z.object({
    bundleId: z.string().min(1).max(64),
    name: z.string().min(1).max(200),
    prompt: z.string(),
    rrule: z.string().min(1).max(512),
    timezone: z.string().min(1).max(128),
    timezoneExplicit: z.boolean().optional(),
    enabled: z.boolean(),
    runsIn: z.enum(['new', 'chat']),
    resultsTo: BotMigrationResultsTargetSchema,
    letBotReact: z.boolean().optional(),
    precheck: z
      .object({
        command: z.string().min(1).max(2048),
        timeoutSeconds: z.number().int().positive().max(3600)
      })
      .nullable()
      .optional(),
    extraAgentArgs: z.string().max(2048).optional(),
    missedRunGraceMinutes: z.number().int().nonnegative().max(10080).optional(),
    portable: z.boolean(),
    nonPortableReasons: z.array(z.string().max(300)).max(20),
    eventTriggers: z
      .array(
        z.object({
          source: z.string().max(64),
          event: z.string().max(128)
        })
      )
      .max(32)
      .optional()
  })
)
export type BotMigrationAutomation = z.infer<typeof BotMigrationAutomationSchema>

export const BotMigrationItemLinkSchema = lazyZodSchema(() =>
  z.union([
    z.object({ kind: z.literal('pr'), ref: z.string().min(1).max(512) }),
    z.object({ kind: z.literal('url'), ref: z.string().min(1).max(2048) }),
    z.object({ kind: z.literal('file'), ref: SafeRelativePathSchema }),
    z.object({ kind: z.literal('automation'), bundleAutomationId: z.string().min(1).max(64) })
  ])
)
export type BotMigrationItemLink = z.infer<typeof BotMigrationItemLinkSchema>

export const BotMigrationItemCommentSchema = lazyZodSchema(() =>
  z.object({
    authorKind: z.enum(['bot', 'owner', 'system']),
    text: z.string(),
    createdAt: z.number().int().nonnegative()
  })
)
export type BotMigrationItemComment = z.infer<typeof BotMigrationItemCommentSchema>

export const BotMigrationItemSchema = lazyZodSchema(() =>
  z.object({
    bundleId: z.string().min(1).max(64),
    sourceNumber: z.number().int().positive(),
    title: z.string().min(1).max(200),
    description: z.string().max(20_000).optional(),
    doneMeans: z.string().max(2_000).optional(),
    status: z.enum(BOT_ITEM_OPEN_STATUSES as ['planned', 'working', 'waiting', 'needs_you']),
    waitNote: z.string().max(200).optional(),
    links: z.array(BotMigrationItemLinkSchema).max(200),
    droppedLinks: z
      .array(
        z.object({
          kind: z.string().max(32),
          ref: z.string().max(512),
          reason: z.string().max(200)
        })
      )
      .max(200),
    comments: z.array(BotMigrationItemCommentSchema).max(500)
  })
)
export type BotMigrationItem = z.infer<typeof BotMigrationItemSchema>

export const BotMigrationSecretRequirementSchema = lazyZodSchema(() =>
  z.object({
    scope: z.enum(['mcp-tool', 'connector', 'file']),
    target: z.string().min(1).max(256),
    names: z.array(z.string().min(1).max(256)).max(100),
    note: z.string().max(300).optional()
  })
)
export type BotMigrationSecretRequirement = z.infer<typeof BotMigrationSecretRequirementSchema>

export const BotMigrationWarningSchema = lazyZodSchema(() =>
  z.object({
    kind: z.string().min(1).max(64),
    name: z.string().min(1).max(256),
    reason: z.string().min(1).max(300)
  })
)
export type BotMigrationWarning = z.infer<typeof BotMigrationWarningSchema>

export const BotMigrationLookAroundSchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean(),
    every: z.enum(LOOK_AROUND_EVERY_CHOICES).catch('every-4h'),
    weekdaysOnly: z.boolean(),
    focus: z.string().max(LOOK_AROUND_FOCUS_MAX_LENGTH)
  })
)
export type BotMigrationLookAround = z.infer<typeof BotMigrationLookAroundSchema>

export const BotMigrationHandoffSchema = lazyZodSchema(() =>
  z.object({
    homeChatTranscript: z
      .string()
      .max(4 * 1024 * 1024)
      .optional(),
    summary: z
      .string()
      .max(1024 * 1024)
      .optional(),
    messageCount: z.number().int().nonnegative().optional(),
    sourceHost: z.string().max(256).optional(),
    sourcePlatform: z.string().max(64).optional(),
    rewrittenPathCount: z.number().int().nonnegative().optional(),
    redactedSecretCount: z.number().int().nonnegative().optional()
  })
)
export type BotMigrationHandoff = z.infer<typeof BotMigrationHandoffSchema>

export const BotMigrationBundleV1Schema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(BOT_MIGRATION_SCHEMA_VERSION),
    kind: z.literal(BOT_MIGRATION_BUNDLE_KIND),
    exportedAt: z.string().min(1).max(64),
    bot: z.object({
      name: z.string().trim().min(1).max(200),
      agent: z.enum(BOT_AGENTS),
      avatar: z.string().max(200).optional(),
      avatarColor: z.string().max(64).optional(),
      avatarOutfit: z.string().max(64).optional(),
      avatarImageBase64: z
        .string()
        .max(4 * 1024 * 1024)
        .optional(),
      purpose: z.string().max(500).optional(),
      lookAround: BotMigrationLookAroundSchema.optional()
    }),
    files: z.array(BotMigrationFileSchema).max(BOT_MIGRATION_MAX_FILES),
    tools: z.array(BotMigrationToolSchema).max(100),
    automations: z.array(BotMigrationAutomationSchema).max(200),
    openItems: z.array(BotMigrationItemSchema).max(500),
    handoff: BotMigrationHandoffSchema.optional(),
    secretsRequired: z.array(BotMigrationSecretRequirementSchema).max(200),
    exportWarnings: z.array(BotMigrationWarningSchema).max(500)
  })
)
export type BotMigrationBundleV1 = z.infer<typeof BotMigrationBundleV1Schema>
