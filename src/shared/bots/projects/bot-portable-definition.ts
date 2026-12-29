// A bot's portable definition, saved in a user-chosen backup directory: its role (SOUL.md), its own
// private skills, selected memory files and linked project references. Live sessions, browser
// profiles and credentials never belong to it.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { validateSkillPackageName } from '../../skills/packages/skill-package-manifest'
import { BOT_AGENTS, BotNameSchema } from '../../bot-types'
import { BotLinkedProjectListSchema } from './bot-linked-projects'

export const BOT_PORTABLE_DEFINITION_SCHEMA_VERSION = 1
export const BOT_PORTABLE_DEFINITION_KIND = 'orca-bot-definition'
const BOT_PORTABLE_DEFINITION_FILE_PREFIX = 'orca-bot-'
const BOT_PORTABLE_DEFINITION_FILE_SUFFIX = '.json'
export const BOT_PORTABLE_DEFINITION_FILES_MAX = 512
const BOT_PORTABLE_DEFINITION_SKILLS_MAX = 64
const BOT_PORTABLE_DEFINITION_MEMORY_MAX = 200
const BOT_PORTABLE_DEFINITION_SINGLE_FILE_BYTES_MAX = 4 * 1024 * 1024
export const BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX = 32 * 1024 * 1024
const BOT_PORTABLE_DEFINITION_SOUL_BYTES_MAX = 512 * 1024
const BOT_PORTABLE_DEFINITION_MEMORY_BYTES_MAX = 4 * 1024 * 1024

export const BOT_PORTABLE_DEFINITION_NEWER_ERROR = 'bot-definition-newer-schema'
export const BOT_PORTABLE_DEFINITION_INVALID_ERROR = 'bot-definition-invalid'
export const BOT_PORTABLE_DEFINITION_SIZE_ERROR = 'bot-definition-too-large'
export const BOT_PORTABLE_DEFINITION_PATH_ERROR = 'bot-definition-path-not-allowed'

const noControlCharacters = (value: string): boolean => !/\p{Cc}/u.test(value)

function isBotDefinitionBase64(value: string): boolean {
  if (value.length % 4 !== 0) {
    return false
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const end = value.length - padding
  if (padding > 0 && end < 2) {
    return false
  }
  for (let index = 0; index < end; index += 1) {
    const code = value.charCodeAt(index)
    const alphabet =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47
    if (!alphabet) {
      return false
    }
  }
  return true
}

const PartName = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(64)
    .refine((name) => {
      try {
        validateSkillPackageName(name)
        return true
      } catch {
        return false
      }
    }, 'Use lowercase letters, digits and dashes')
)

/** A relative `/`-separated path inside a skill folder; no parent parts, roots, backslashes or links. */
function isSafeBotDefinitionFilePath(path: string): boolean {
  if (
    !path ||
    path.length > 1024 ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path)
  ) {
    return false
  }
  const parts = path.split('/')
  return parts.every(
    (part) =>
      part.length > 0 &&
      part !== '.' &&
      part !== '..' &&
      part === part.trim() &&
      noControlCharacters(part)
  )
}

const BotDefinitionSkillFileSchema = lazyZodSchema(() =>
  z.object({
    path: z
      .string()
      .min(1)
      .max(1024)
      .refine(isSafeBotDefinitionFilePath, 'Invalid skill file path'),
    executable: z.boolean(),
    /** Exact file bytes, base64 encoded. */
    contentBase64: z
      .string()
      .max(Math.ceil(BOT_PORTABLE_DEFINITION_SINGLE_FILE_BYTES_MAX / 3) * 4)
      .refine(isBotDefinitionBase64, 'Invalid file content')
  })
)

const BotDefinitionSkillSchema = lazyZodSchema(() =>
  z.object({
    name: PartName,
    files: z
      .array(BotDefinitionSkillFileSchema)
      .min(1)
      .max(BOT_PORTABLE_DEFINITION_FILES_MAX)
      .refine(
        (files) =>
          files.some((file) => file.path === 'SKILL.md') &&
          new Set(files.map((file) => file.path)).size === files.length,
        'A skill needs one SKILL.md and unique file paths'
      )
  })
)

const BotDefinitionMemorySchema = lazyZodSchema(() =>
  z.object({
    topic: PartName,
    text: z.string().max(BOT_PORTABLE_DEFINITION_MEMORY_BYTES_MAX)
  })
)

const BotPortableDefinitionSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(BOT_PORTABLE_DEFINITION_SCHEMA_VERSION),
    kind: z.literal(BOT_PORTABLE_DEFINITION_KIND),
    name: BotNameSchema,
    agentHint: z.enum(BOT_AGENTS),
    soul: z.string().max(BOT_PORTABLE_DEFINITION_SOUL_BYTES_MAX),
    skills: z
      .array(BotDefinitionSkillSchema)
      .max(BOT_PORTABLE_DEFINITION_SKILLS_MAX)
      .refine(
        (skills) => new Set(skills.map((skill) => skill.name)).size === skills.length,
        'Skill names must be unique'
      ),
    memory: z
      .array(BotDefinitionMemorySchema)
      .max(BOT_PORTABLE_DEFINITION_MEMORY_MAX)
      .refine(
        (notes) => new Set(notes.map((note) => note.topic)).size === notes.length,
        'Memory topics must be unique'
      ),
    /** Folder Projects linked when the definition was saved. A host without them shows unresolved links. */
    projects: BotLinkedProjectListSchema.optional(),
    exportedAt: z.string().max(64).optional()
  })
)

export type BotDefinitionSkillFile = z.infer<typeof BotDefinitionSkillFileSchema>
export type BotPortableDefinition = z.infer<typeof BotPortableDefinitionSchema>

export function botDefinitionFileName(botFolder: string): string {
  return `${BOT_PORTABLE_DEFINITION_FILE_PREFIX}${botFolder}${BOT_PORTABLE_DEFINITION_FILE_SUFFIX}`
}

/** The definition in a backup file, or a stable error code the host/CLI turns into copy. */
export function parseBotPortableDefinition(value: unknown): BotPortableDefinition {
  const version =
    value && typeof value === 'object' && 'schemaVersion' in value
      ? (value as { schemaVersion?: unknown }).schemaVersion
      : null
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version > BOT_PORTABLE_DEFINITION_SCHEMA_VERSION
  ) {
    throw new Error(BOT_PORTABLE_DEFINITION_NEWER_ERROR)
  }
  const parsed = BotPortableDefinitionSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(BOT_PORTABLE_DEFINITION_INVALID_ERROR)
  }
  let totalBytes = new TextEncoder().encode(parsed.data.soul).length
  for (const skill of parsed.data.skills) {
    for (const file of skill.files) {
      // Base64 is at most 4 bytes per 3 decoded bytes; refuse before decoding oversized backups.
      totalBytes += Math.floor((file.contentBase64.length * 3) / 4)
      if (totalBytes > BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX) {
        throw new Error(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
      }
    }
  }
  for (const note of parsed.data.memory) {
    totalBytes += new TextEncoder().encode(note.text).length
    if (totalBytes > BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX) {
      throw new Error(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
    }
  }
  return parsed.data
}
