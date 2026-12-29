// Trusted local app registration, external per-project bot binding, preset bundle contract,
// and dual-end session/worker mapping types. Pure shared module (no Node-only imports).
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  MAX_BOT_AVATAR_BYTES,
  MAX_BOT_AVATAR_SIZE,
  MIN_BOT_AVATAR_SOURCE_SIDE
} from '../bot-avatar'
import { readPngDimensions } from '../file-preview/raster-image-dimensions'
import type { BOT_AGENTS } from './core/bot-agents'

type BotAgent = (typeof BOT_AGENTS)[number]

export const TRUSTED_APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/
export const TRUSTED_APP_NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/
export const TRUSTED_APP_EXTERNAL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/
export const BOT_PRESET_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/
export const BOT_PRESET_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
export const BOT_PRESET_WORKER_ROLE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const BOT_PRESET_SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

export const TRUSTED_APP_MAX_NAMESPACES = 16
export const TRUSTED_APP_MAX_PRESET_IDS = 32
export const BOT_PRESET_SCHEMA_VERSION = 1
export const BOT_PRESET_MAX_TEXT_BYTES = 256 * 1024
export const BOT_PRESET_MAX_TOTAL_BYTES = 4 * 1024 * 1024
export const BOT_PRESET_MAX_WORKERS = 32
export const BOT_PRESET_MAX_WORKER_SKILLS = 32
export const BOT_PRESET_MANIFEST_FILE = 'manifest.json'
export const BOT_HOME_PRESET_RECEIPT_FILE = 'preset-manifest.json'
export const BOT_HOME_SYSTEM_FILE = 'SYSTEM.md'

export const TRUSTED_APP_TOKEN_ENV = 'ORCA_TRUSTED_APP_TOKEN'

export const TRUSTED_APP_ERROR_CODES = [
  'trusted_app_not_registered',
  'trusted_app_unauthorized',
  'trusted_app_scope_denied',
  'trusted_app_agent_caller_forbidden',
  'bot_preset_invalid',
  'bot_preset_digest_mismatch'
] as const

/** Validated POSIX relative file path inside a preset bundle; rejects traversal, drive prefixes, and control chars. */
export function isSafePresetRelativePath(value: string): boolean {
  if (!value || value.length > 256 || value.includes('\\') || value.includes('\0')) {
    return false
  }
  if (/[\p{Cc}]/u.test(value) || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    return false
  }
  const segments = value.split('/')
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

const PresetRelativePathSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .refine(isSafePresetRelativePath, 'Preset path must be a safe relative POSIX path')
)

export const BotPresetWorkerManifestSchema = lazyZodSchema(() =>
  z
    .object({
      file: PresetRelativePathSchema,
      scope: z.string().trim().min(1).max(64).optional(),
      skills: z
        .array(z.string().regex(BOT_PRESET_SKILL_NAME_PATTERN))
        .max(BOT_PRESET_MAX_WORKER_SKILLS)
        .default([])
    })
    .strict()
)

export const BotPresetManifestSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(BOT_PRESET_SCHEMA_VERSION),
      presetId: z.string().regex(BOT_PRESET_ID_PATTERN),
      version: z.string().regex(BOT_PRESET_VERSION_PATTERN),
      displayName: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .refine((name) => !/\p{Cc}/u.test(name), 'Display name cannot contain control characters'),
      enabledByDefault: z.boolean().optional(),
      avatar: PresetRelativePathSchema.optional(),
      soul: PresetRelativePathSchema,
      system: PresetRelativePathSchema.optional(),
      workers: z
        .record(z.string().regex(BOT_PRESET_WORKER_ROLE_PATTERN), BotPresetWorkerManifestSchema)
        .refine(
          (workers) => Object.keys(workers).length <= BOT_PRESET_MAX_WORKERS,
          `At most ${BOT_PRESET_MAX_WORKERS} worker templates are allowed`
        )
        .optional()
    })
    .strict()
)

export type BotPresetManifest = z.infer<typeof BotPresetManifestSchema>

export const BotPresetAvatarReceiptSchema = lazyZodSchema(() =>
  z.object({
    path: PresetRelativePathSchema,
    sha256: z.string().regex(SHA256_HEX_PATTERN),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive()
  })
)

export const BotPresetWorkerReceiptSchema = lazyZodSchema(() =>
  z.object({
    file: PresetRelativePathSchema,
    scope: z.string().min(1).max(64).optional(),
    skills: z.array(z.string().min(1).max(64)).max(BOT_PRESET_MAX_WORKER_SKILLS),
    sha256: z.string().regex(SHA256_HEX_PATTERN)
  })
)

export const BotPresetFileReceiptSchema = lazyZodSchema(() =>
  z.object({
    sha256: z.string().regex(SHA256_HEX_PATTERN),
    bytes: z.number().int().nonnegative()
  })
)

export const BotPresetLoadReceiptSchema = lazyZodSchema(() =>
  z.object({
    presetId: z.string().regex(BOT_PRESET_ID_PATTERN),
    version: z.string().regex(BOT_PRESET_VERSION_PATTERN),
    displayName: z.string().min(1).max(64),
    digest: z.string().regex(SHA256_HEX_PATTERN),
    status: z.enum(['applied', 'preserved']),
    loadedAt: z.number().int().nonnegative(),
    avatar: BotPresetAvatarReceiptSchema.nullable(),
    files: z.record(z.string(), BotPresetFileReceiptSchema),
    workers: z.record(z.string(), BotPresetWorkerReceiptSchema),
    preservedUserData: z.boolean()
  })
)

export type BotPresetLoadReceipt = z.infer<typeof BotPresetLoadReceiptSchema>

/** Stored on the Bot record for idempotent external per-project lookup. */
export const BotExternalBindingSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string().regex(TRUSTED_APP_ID_PATTERN),
    externalKey: z.string().regex(TRUSTED_APP_EXTERNAL_KEY_PATTERN),
    projectId: z.string().min(1).max(256).optional(),
    projectName: z.string().min(1).max(200).optional(),
    presetId: z.string().regex(BOT_PRESET_ID_PATTERN).optional(),
    presetVersion: z.string().regex(BOT_PRESET_VERSION_PATTERN).optional(),
    presetDigest: z.string().regex(SHA256_HEX_PATTERN).optional(),
    boundAt: z.number().int().nonnegative()
  })
)

export type BotExternalBinding = z.infer<typeof BotExternalBindingSchema>

export type TrustedBotAppSummary = {
  appId: string
  displayName: string
  allowedNamespaces: string[]
  allowedPresetIds?: string[]
  defaultAgent?: BotAgent
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  lastExternalKey?: string
}

export type BotSessionChatMapping = {
  chatId: string
  sessionId: string
  address: string
  title: string | null
  home: boolean
  closed: boolean
  lastActivityAt: number
}

export type BotSessionWorkerMapping = {
  dispatchId: string
  taskId: string | null
  runId: string | null
  chatId: string | null
  workerSessionId: string | null
  title: string | null
  status: string
  settled: boolean
  failed: boolean
  agent: string | null
  worktreeId: string | null
  host: string
  at: number | null
}

export type BotSessionMapping = {
  botId: string
  botAddress: string
  folderWorkspaceKey: string
  homeChatSessionId: string | null
  homeChatAddress: string | null
  chats: BotSessionChatMapping[]
  workers: BotSessionWorkerMapping[]
}

export type BotTrustedSummary = {
  id: string
  name: string
  agent: BotAgent
  folder: string
  folderWorkspaceId: string
  avatar: string | null
  paused: boolean
  chatSessionId: string | null
}

export type BotTrustedEnsureResult = {
  created: boolean
  bound: true
  binding: BotExternalBinding
  bot: BotTrustedSummary
  sessionMapping: BotSessionMapping
  loaded: BotPresetLoadReceipt | null
}

export type BotBindingInspectResult =
  | {
      bound: false
      binding: null
      bot: null
      sessionMapping: null
      loaded: null
    }
  | {
      bound: true
      binding: BotExternalBinding | null
      bot: BotTrustedSummary
      sessionMapping: BotSessionMapping
      loaded: BotPresetLoadReceipt | null
    }

export function normalizeTrustedAppNamespaces(
  appId: string,
  namespaces?: readonly string[]
): string[] {
  const raw = namespaces && namespaces.length > 0 ? namespaces : [`${appId}:`]
  return [...new Set(raw.map((entry) => entry.trim()).filter(Boolean))].sort()
}

export function normalizeTrustedAppPresetIds(presetIds?: readonly string[]): string[] | undefined {
  if (!presetIds || presetIds.length === 0) {
    return undefined
  }
  return [...new Set(presetIds.map((entry) => entry.trim()).filter(Boolean))].sort()
}

/** True when `externalKey` begins with one of the app's approved namespace prefixes. */
export function isExternalKeyInNamespaces(
  externalKey: string,
  allowedNamespaces: readonly string[]
): boolean {
  return allowedNamespaces.some((prefix) => externalKey.startsWith(prefix))
}

/** Pure PNG structural check: valid IHDR square dimensions in [128, 2000], <= 2MB, and whole chunks ending in IEND. */
export function validatePresetAvatarPng(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BOT_AVATAR_BYTES) {
    return null
  }
  const dims = readPngDimensions(bytes)
  if (
    !dims ||
    dims.width !== dims.height ||
    dims.width < MIN_BOT_AVATAR_SOURCE_SIDE ||
    dims.width > MAX_BOT_AVATAR_SIZE
  ) {
    return null
  }
  // Walk PNG chunks from byte 8 to verify the stream is neither truncated nor malformed.
  let offset = 8
  let sawIend = false
  let sawIdat = false
  while (offset + 12 <= bytes.byteLength) {
    const length =
      (((bytes[offset]! << 24) >>> 0) |
        (bytes[offset + 1]! << 16) |
        (bytes[offset + 2]! << 8) |
        bytes[offset + 3]!) >>>
      0
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    )
    const nextOffset = offset + 12 + length
    if (nextOffset > bytes.byteLength) {
      return null
    }
    if (type === 'IDAT') {
      sawIdat = true
    }
    offset = nextOffset
    if (type === 'IEND') {
      sawIend = length === 0
      break
    }
  }
  return sawIend && sawIdat && offset === bytes.byteLength ? dims : null
}
