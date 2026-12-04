import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { normalizeExecutionHostId } from '../../execution-host/execution-host'
import { AiVaultSessionAccountHomeSchema } from './ai-vault-session-account-home'
import { AI_VAULT_SCOPE_PATHS_MAX_COUNT } from './ai-vault-types'

const nodePlatformSchema = lazyZodSchema(() =>
  z.enum([
    'aix',
    'android',
    'darwin',
    'freebsd',
    'haiku',
    'linux',
    'openbsd',
    'sunos',
    'win32',
    'cygwin',
    'netbsd'
  ] satisfies NodeJS.Platform[])
)

const executionHostIdSchema = lazyZodSchema(() =>
  z.string().transform((value, ctx) => {
    const normalized = normalizeExecutionHostId(value)
    if (normalized) {
      return normalized
    }
    ctx.addIssue({ code: 'custom', message: 'Invalid execution host id' })
    return z.NEVER
  })
)

const sessionPreviewMessageSchema = lazyZodSchema(() =>
  z.object({
    role: z.enum(['user', 'assistant', 'system', 'tool', 'unknown']),
    text: z.string(),
    timestamp: z.string().nullable()
  })
)

export const AiVaultSessionRowSchema = lazyZodSchema(() =>
  z.object({
    accountHome: AiVaultSessionAccountHomeSchema,
    accountWslDistro: z.string().nullable().optional().catch(undefined),
    id: z.string(),
    executionHostId: executionHostIdSchema,
    executionHostPlatform: nodePlatformSchema.nullable().optional(),
    agent: z.string().min(1),
    sessionId: z.string(),
    title: z.string(),
    titleKind: z.enum(['named', 'fallback']).optional().catch(undefined),
    cwd: z.string().nullable(),
    // Malformed aliases must not discard the entire session.
    cwdAliases: z
      .array(z.string().min(1).max(4096))
      .max(AI_VAULT_SCOPE_PATHS_MAX_COUNT)
      .optional()
      .catch(undefined),
    branch: z.string().nullable(),
    model: z.string().nullable(),
    filePath: z.string(),
    codexHome: z.string().nullable(),
    createdAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
    modifiedAt: z.string(),
    messageCount: z.number(),
    totalTokens: z.number(),
    previewMessages: z.array(sessionPreviewMessageSchema),
    previewMessagesTruncated: z.boolean().optional(),
    antigravityArtifactPath: z.string().optional(),
    antigravityOpeningPrompt: z
      .object({ hash: z.string(), timestamp: z.string().nullable() })
      .optional(),
    firstUserPrompt: z.string().nullable().optional(),
    lastUserPrompt: z.string().nullable().optional(),
    queuedMessageCount: z.number().default(0),
    subagentTranscriptCount: z.number().default(0),
    resumeCommand: z.string(),
    structuredSession: z
      .object({
        sessionId: z.string().min(1).max(512),
        workspaceId: z.string().min(1).max(512)
      })
      .optional(),
    subagent: z
      .object({
        parentSessionId: z.string(),
        agentType: z.string().nullable(),
        status: z.enum(['running', 'completed', 'failed', 'stopped']).nullable()
      })
      .nullable()
      .default(null)
  })
)

export const AiVaultScanIssueSchema = lazyZodSchema(() =>
  z.object({
    executionHostId: executionHostIdSchema.optional(),
    agent: z.string().min(1),
    // Future issue kinds degrade to scope banners; preserve absent kinds for skipped-transcript rows (#15036).
    kind: z
      .union([z.enum(['host', 'scope', 'notice']), z.string().transform(() => 'scope' as const)])
      .optional(),
    path: z.string(),
    unreadableDirectory: z.literal(true).optional(),
    message: z.string(),
    // Optional localization hints; malformed ones fall back to the English message.
    messageCode: z.string().optional().catch(undefined),
    messageParams: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional()
      .catch(undefined),
    messageDetail: z.string().optional().catch(undefined)
  })
)
