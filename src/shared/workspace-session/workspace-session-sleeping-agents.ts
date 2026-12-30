import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { getAgentResumeArgv } from '../agent-launch/startup/agent-resume-argv'
import {
  normalizeAgentProviderSession,
  RESUMABLE_TUI_AGENTS
} from '../agent-session/lifecycle/agent-session-resume'
import { AGENT_EFFORT_LEVEL } from '../agent-launch/choices/agent-effort-level'
import {
  MAX_PROVIDER_SESSION_MODEL_LENGTH,
  PROVIDER_SESSION_MODEL
} from '../agent-session/lifecycle/resume/provider-session-live-settings'
import { isValidTerminalTabId } from '../workspace-layout/terminal-surfaces/terminal-tab-id'
import { normalizeMainAgentStatusField } from '../agent-status/contracts/agent-status-types'
import { salvagingRecord } from '../validation/zod-salvage'
import { isLaunchConfigClaudeAccountId } from '../claude/project-claude-account-preference'

const terminalTabIdSchema = lazyZodSchema(() =>
  z.string().min(1).refine(isValidTerminalTabId, 'terminal tab id must not contain ":"')
)

const agentProviderSessionSchema = lazyZodSchema(() =>
  z.preprocess(
    (raw) => normalizeAgentProviderSession(raw) ?? undefined,
    z.object({
      key: z.enum(['session_id', 'conversation_id']),
      id: z.string().min(1).max(512),
      // Pi resume requires its persisted authoritative transcript path.
      transcriptPath: z.string().min(1).optional(),
      cwd: z.string().min(1).optional(),
      model: z
        .string()
        .max(MAX_PROVIDER_SESSION_MODEL_LENGTH)
        .regex(PROVIDER_SESSION_MODEL)
        .optional(),
      effort: z.string().regex(AGENT_EFFORT_LEVEL).optional(),
      permissionMode: z.string().optional()
    })
  )
)

function hasUnsafeLaunchEnvChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function isUnsafeObjectKey(value: string): boolean {
  return value === '__proto__' || value === 'constructor' || value === 'prototype'
}

const sleepingAgentLaunchEnvSchema = lazyZodSchema(() =>
  z.preprocess(
    (raw) => {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined
      }
      const cleaned: Record<string, string> = Object.create(null)
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const trimmedKey = key.trim()
        if (
          trimmedKey.length === 0 ||
          isUnsafeObjectKey(trimmedKey) ||
          trimmedKey.includes('=') ||
          hasUnsafeLaunchEnvChars(trimmedKey) ||
          typeof value !== 'string' ||
          value.includes('\0')
        ) {
          return undefined
        }
        cleaned[trimmedKey] = value
      }
      return { ...cleaned }
    },
    z.record(z.string(), z.string())
  )
)

// Why drop, not reject: a malformed id must not discard the rest of the resumable launch config.
export const launchConfigClaudeAccountIdSchema = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (isLaunchConfigClaudeAccountId(value) ? value : undefined))
    .pipe(z.union([z.string(), z.undefined()]))
    .optional()
)

/** Shared by the persisted record and terminal.create so both accept the same ids. */
export const forkParentSessionIdSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(512)
    // An id is a value, never an option of the resume line.
    .refine((value) => !value.startsWith('-') && !hasUnsafeLaunchEnvChars(value))
)

export const sleepingAgentLaunchConfigBaseSchema = lazyZodSchema(() =>
  z.object({
    agentCommand: z.string().optional(),
    agentArgs: z.string(),
    agentEnv: sleepingAgentLaunchEnvSchema,
    // AI Vault scans arbitrary OMP roots; retain the exact resume locator for cold restore.
    ompResumeFilePath: z
      .string()
      .trim()
      .min(1)
      .max(32 * 1024)
      .refine((value) => !hasUnsafeLaunchEnvChars(value))
      .optional(),
    claudeAccountId: launchConfigClaudeAccountIdSchema,
    forkParentSessionId: forkParentSessionIdSchema.optional()
  })
)

export const sleepingAgentLaunchConfigSchema = lazyZodSchema(() =>
  z.preprocess((raw) => {
    const parsed = sleepingAgentLaunchConfigBaseSchema.safeParse(raw)
    return parsed.success ? parsed.data : undefined
  }, sleepingAgentLaunchConfigBaseSchema.optional())
)

export const sleepingAgentSessionRecordSchema = lazyZodSchema(() =>
  z
    .object({
      paneKey: z.string().refine((value) => value.length > 0),
      tabId: terminalTabIdSchema.optional(),
      worktreeId: z.string().min(1),
      agent: z.enum(RESUMABLE_TUI_AGENTS),
      providerSession: agentProviderSessionSchema,
      prompt: z.string(),
      state: z.enum(['working', 'blocked', 'waiting', 'done']),
      capturedAt: z.number().finite().positive(),
      updatedAt: z.number().finite().positive(),
      terminalTitle: z.string().optional(),
      lastAssistantMessage: z.string().optional(),
      terminalHandle: z.string().min(1).max(200).optional(),
      interrupted: z.boolean().optional(),
      // A malformed value drops the field, never the record.
      mainAgent: z.unknown().transform(normalizeMainAgentStatusField).optional(),
      connectionId: z.string().nullable().optional(),
      launchConfig: sleepingAgentLaunchConfigSchema.optional(),
      claudeAccountId: launchConfigClaudeAccountIdSchema,
      origin: z.enum(['worktree-sleep', 'quit', 'live']).optional(),
      restoreOnTabOpenOnly: z.boolean().optional()
    })
    .refine(
      (record) => getAgentResumeArgv(record.agent, record.providerSession) !== null,
      // Resume must use a supported provider key; Pi also requires its transcript path.
      { message: 'provider session is not resumable for this agent', path: ['providerSession'] }
    )
)

export const sleepingAgentSessionsByPaneKeySchema = lazyZodSchema(() =>
  salvagingRecord(
    z.string().refine((paneKey) => !isUnsafeObjectKey(paneKey)),
    sleepingAgentSessionRecordSchema,
    (paneKey, record) => record.paneKey === paneKey
  ).transform((records) => (Object.keys(records).length > 0 ? records : undefined))
)
