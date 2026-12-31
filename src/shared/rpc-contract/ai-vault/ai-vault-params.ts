import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { AiVaultAgentSchema } from '../../ai-vault/contracts/ai-vault-agent-schema'
import { boundedAiVaultScopeArgs } from '../../ai-vault/contracts/ai-vault-types'
import { OptionalBoolean } from '../rpc-param-primitives'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  AI_VAULT_SESSION_TITLE_REQUEST_MAX_COUNT,
  AI_VAULT_TITLE_AGENTS
} from '../../ai-vault/contracts/ai-vault-session-title'

// Bound discovery input; scopePaths are host-local match prefixes, never traversal paths.
const AI_VAULT_SCOPE_PATH_MAX_LENGTH = 4096

const AI_VAULT_LIMIT_MAX = 2000

const executionHostIdSchema = lazyZodSchema(() =>
  z.string().transform((value, ctx): `runtime:${string}` => {
    const parsed = parseExecutionHostId(value)
    if (parsed?.kind === 'runtime') {
      return parsed.id
    }
    ctx.addIssue({
      code: 'custom',
      message: 'Invalid runtime execution host id'
    })
    return z.NEVER
  })
)

export const AiVaultListSessionsParams = lazyZodSchema(() =>
  z
    .object({
      limit: z
        .unknown()
        .transform((value) =>
          typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
        )
        .pipe(z.union([z.number().int(), z.undefined()]))
        .optional(),
      includeAntigravityIdeSessions: OptionalBoolean,
      includeArchived: OptionalBoolean,
      unlimited: OptionalBoolean,
      force: OptionalBoolean,
      afterFingerprint: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .nullable()
        .optional(),
      scopePaths: z.array(z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH)).optional(),
      scopeOnly: OptionalBoolean,
      // Host ID only restamps cached results; desktop/web send it, mobile omits it. Scanning stays host-local.
      executionHostId: executionHostIdSchema.optional()
    })
    .superRefine((params, ctx) => {
      if (params.unlimited !== true && params.limit && params.limit > AI_VAULT_LIMIT_MAX) {
        ctx.addIssue({ code: 'custom', path: ['limit'], message: 'Limit exceeds maximum' })
      }
    })
    // Clamp to preserve older uncapped clients; scopes only widen discovery.
    .transform(({ scopePaths, scopeOnly, ...params }) => ({
      ...params,
      ...boundedAiVaultScopeArgs(scopePaths, scopeOnly)
    }))
)

const AiVaultRowResumeParams = lazyZodSchema(() =>
  z
    .object({
      agent: AiVaultAgentSchema,
      sessionId: z.string().min(1).max(512).optional(),
      filePath: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH),
      codexHome: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH).nullable(),
      executionHostId: z.string().optional(),
      fork: z.boolean().optional(),
      forkThroughEntryId: z.string().min(1).max(512).optional(),
      destinationCwd: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH).optional(),
      followSelectedAccount: z.boolean().optional()
    })
    .strict()
)

export const AiVaultPrepareSessionResumeParams = lazyZodSchema(() =>
  z.union([
    AiVaultRowResumeParams,
    z
      .object({
        agent: AiVaultAgentSchema,
        filePath: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH),
        executionHostId: z.string().optional(),
        chatFolder: z
          .object({
            cwd: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH),
            createdAt: z.string().max(64).optional(),
            updatedAt: z.string().max(64).optional(),
            latestCwd: z.string().max(AI_VAULT_SCOPE_PATH_MAX_LENGTH).optional(),
            // Unused, but the first apps that ask send it, and a refusal reads as an older host.
            resumeCommand: z.string().max(32_768).optional()
          })
          .strict()
      })
      .strict(),
    z
      .object({
        agent: z.literal('opencode2'),
        filePath: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH),
        executionHostId: z.string(),
        copyCommandOnly: z.literal(true)
      })
      .strict(),
    z
      .object({
        sourceChat: z
          .object({
            sessionId: z.string().min(1).max(512),
            workspaceId: z.string().min(1).max(512)
          })
          .strict(),
        executionHostId: z.string().optional(),
        fork: z.literal(true)
      })
      .strict()
  ])
)

export const AiVaultSessionTitlesParams = lazyZodSchema(() =>
  z.object({
    requests: z
      .array(
        z.object({
          agent: z.enum(AI_VAULT_TITLE_AGENTS),
          sessionId: z.string().min(1).max(512),
          transcriptPath: z.string().min(1).max(32_768).optional()
        })
      )
      .max(AI_VAULT_SESSION_TITLE_REQUEST_MAX_COUNT)
  })
)

// The host revalidates the path against its own roots; no host id travels because the host deletes only its own files.
export const AiVaultDeleteSessionParams = lazyZodSchema(() =>
  z.object({
    agent: AiVaultAgentSchema,
    sessionId: z.string().min(1).max(512).optional(),
    filePath: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH)
  })
)

// Only the row identity travels; the host reads its own database and writes the snapshot locally.
export const AiVaultPrepareSessionHandoffParams = lazyZodSchema(() =>
  z.object({
    agent: AiVaultAgentSchema,
    sessionId: z.string().min(1).max(512).optional(),
    filePath: z.string().min(1).max(AI_VAULT_SCOPE_PATH_MAX_LENGTH)
  })
)

// Longer preview text is cut, not refused: the host bounds the transcript it builds anyway.
const HANDOFF_PREVIEW_TEXT_MAX = 16 * 1024
const handoffText = lazyZodSchema(() =>
  z.string().transform((value) => sliceAtCodeUnitLimit(value, HANDOFF_PREVIEW_TEXT_MAX))
)

// The phone sends the History row it shows; the host saves a database row and builds desktop's prompt.
export const AiVaultPrepareSessionHandoffPromptParams = lazyZodSchema(() =>
  AiVaultPrepareSessionHandoffParams.extend({
    title: handoffText,
    cwd: z.string().max(AI_VAULT_SCOPE_PATH_MAX_LENGTH).nullable(),
    lastUserPrompt: handoffText.nullable().optional(),
    previewMessages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant', 'system', 'tool', 'unknown']),
          text: handoffText
        })
      )
      .max(200)
  })
)
