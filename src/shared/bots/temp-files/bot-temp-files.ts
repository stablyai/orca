// Shared rules, schemas and contracts for per-bot temporary folders, home keep-lists, pinning, and clean-up.
import * as z from 'zod'
import { BOT_AVATAR_FILE } from '../../bot-avatar'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Environment variable exposing a bot's dedicated temporary folder outside its home. */
export const BOT_TEMP_DIR_ENV = 'ORCA_BOT_TEMP_DIR'

const BOT_TEMP_RETENTION_DAYS_MIN = 1
const BOT_TEMP_RETENTION_DAYS_MAX = 365
export const BOT_TEMP_RETENTION_DAYS_PRESETS = [3, 7, 14, 30] as const
const BOT_PINNED_HOME_FILES_MAX = 200

/** Built-in top-level entries that belong in a bot's home folder and are never moved by tidying. */
const BOT_HOME_KEEP_ENTRIES = [
  'SOUL.md',
  'MEMORY.md',
  'memory',
  'AGENTS.md',
  'CLAUDE.md',
  'bot.json',
  BOT_AVATAR_FILE,
  'skills',
  '.orca',
  '.claude',
  '.agents',
  'import'
] as const

const BOT_HOME_KEEP_EXACT = new Set<string>(BOT_HOME_KEEP_ENTRIES)
const BOT_HOME_KEEP_LOWER = new Set<string>(
  BOT_HOME_KEEP_ENTRIES.map((entry) => entry.toLowerCase())
)

/** Positive integer retention window (1..365 days) for automatic temp clean-up. */
export const BotTempRetentionDaysSchema = lazyZodSchema(() =>
  z.number().int().min(BOT_TEMP_RETENTION_DAYS_MIN).max(BOT_TEMP_RETENTION_DAYS_MAX)
)

/** Validates a single top-level entry name inside a bot's home with no traversal or path separators. */
export function isSafePinnedHomeEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name.trim().length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !/\p{Cc}/u.test(name)
  )
}

export const BotPinnedHomeFileSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(255)
    .refine(
      isSafePinnedHomeEntryName,
      'Pinned home entry must be a single top-level name inside the bot home'
    )
)

export const BotPinnedHomeFilesSchema = lazyZodSchema(() =>
  z.array(BotPinnedHomeFileSchema).max(BOT_PINNED_HOME_FILES_MAX)
)

export function normalizeBotHomeEntryKey(name: string, platform?: string): string {
  return platform === 'win32' ? name.toLowerCase() : name
}

export function normalizePinnedHomeFiles(names: readonly string[], platform?: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const name of names) {
    if (!isSafePinnedHomeEntryName(name)) {
      continue
    }
    const key = normalizeBotHomeEntryKey(name, platform)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(name)
  }
  return result
}

export function togglePinnedHomeFile(
  current: readonly string[] | undefined,
  name: string,
  pinned: boolean,
  platform?: string
): string[] {
  if (!isSafePinnedHomeEntryName(name)) {
    return normalizePinnedHomeFiles(current ?? [], platform)
  }
  const targetKey = normalizeBotHomeEntryKey(name, platform)
  const existing = normalizePinnedHomeFiles(current ?? [], platform)
  const filtered = existing.filter(
    (entry) => normalizeBotHomeEntryKey(entry, platform) !== targetKey
  )
  return pinned ? [...filtered, name] : filtered
}

export function isBotHomeKeepEntry(name: string, platform?: string): boolean {
  return platform === 'win32'
    ? BOT_HOME_KEEP_LOWER.has(name.toLowerCase())
    : BOT_HOME_KEEP_EXACT.has(name)
}

export function isBotHomePinnedEntry(
  name: string,
  pinnedHomeFiles: readonly string[] | undefined,
  platform?: string
): boolean {
  if (!pinnedHomeFiles?.length) {
    return false
  }
  const key = normalizeBotHomeEntryKey(name, platform)
  return pinnedHomeFiles.some(
    (entry) => isSafePinnedHomeEntryName(entry) && normalizeBotHomeEntryKey(entry, platform) === key
  )
}

export type BotHomeEntryRole = 'home' | 'pinned' | 'other'

export function classifyBotHomeEntry(
  name: string,
  pinnedHomeFiles: readonly string[] | undefined,
  platform?: string
): BotHomeEntryRole {
  if (isBotHomeKeepEntry(name, platform)) {
    return 'home'
  }
  if (isBotHomePinnedEntry(name, pinnedHomeFiles, platform)) {
    return 'pinned'
  }
  return 'other'
}

export type BotTempCleanupSkipReason =
  | 'home_keep'
  | 'pinned'
  | 'git_worktree'
  | 'symlink'
  | 'in_use'
  | 'within_retention'

export type BotTempCleanupEntryKind = 'file' | 'directory' | 'symlink' | 'other'

export type BotTempCleanupMoveItem = {
  name: string
  sourcePath: string
  destinationPath: string
  kind: BotTempCleanupEntryKind
  sizeBytes: number
  mtimeMs: number
}

export type BotTempCleanupDeleteItem = {
  name: string
  path: string
  kind: BotTempCleanupEntryKind
  sizeBytes: number
  mtimeMs: number
}

export type BotTempCleanupSkippedItem = {
  name: string
  path: string
  location: 'home' | 'temp'
  reason: BotTempCleanupSkipReason
}

export type BotTempCleanupResult = {
  botId: string
  homeDir: string
  tempDir: string
  dryRun: boolean
  retentionDays: number | null
  toMoveToTemp: BotTempCleanupMoveItem[]
  toDeleteFromTemp: BotTempCleanupDeleteItem[]
  movedToTemp: BotTempCleanupMoveItem[]
  deletedFromTemp: BotTempCleanupDeleteItem[]
  skipped: BotTempCleanupSkippedItem[]
}

export type BotTempFolderInfo = {
  botId: string
  homeDir: string
  tempDir: string
  retentionDays: number | null
  pinnedHomeFiles: string[]
}
