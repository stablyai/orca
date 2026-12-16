import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS } from '../../workspace-cleanup/workspace-cleanup-run'
import {
  RepoWorkspaceCleanupPolicyParam,
  WorkspaceCleanupRulesParam
} from './workspace-cleanup-policy-params'

/** Previews the host's rules, or `rules` in place of its global rules; `repoOverride` scopes the preview to one project with a hypothetical policy. */
export const WorkspaceCleanupPreviewParams = lazyZodSchema(() =>
  z
    .object({
      rules: WorkspaceCleanupRulesParam.optional(),
      repoOverride: z
        .object({
          repoId: z.string().min(1).max(4096),
          policy: RepoWorkspaceCleanupPolicyParam
        })
        .strict()
        .optional()
    })
    .strict()
    .default({})
)

export const WorkspaceCleanupScheduleParams = lazyZodSchema(() =>
  z
    .object({
      schedule: z
        .object({
          mode: z.enum(['hourly', 'daily', 'startup']),
          dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          onlyWhenIdle: z.boolean(),
          idleMinutes: z.number().int().min(1).max(240)
        })
        .strict()
        .optional()
    })
    .strict()
    .default({})
)

/** Starts a run now, or joins the one already going. */
export const WorkspaceCleanupRunNowParams = lazyZodSchema(() =>
  z
    .object({ trigger: z.enum(['run-now', 'cli']).optional() })
    .strict()
    .default({})
)

export const WorkspaceCleanupDeleteOldOrcaChatsParams = lazyZodSchema(() =>
  z.object({ previewId: z.uuid(), replyBy: z.number().int().positive() }).strict()
)

export const WorkspaceCleanupApplyRulesParams = lazyZodSchema(() =>
  z
    .object({
      rules: WorkspaceCleanupRulesParam,
      expectedRules: WorkspaceCleanupRulesParam,
      worktreeIds: z.array(z.string().min(1).max(4096)).max(5000),
      expectedBranches: z
        .record(z.string().min(1).max(4096), z.string().max(512))
        .refine((record) => Object.keys(record).length <= 5000)
        .optional(),
      timeoutMs: z.number().int().nonnegative().max(WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS)
    })
    .strict()
)

/** The workspaces this client holds unsaved editor buffers in on this host; replaces its last report. */
export const WorkspaceCleanupReportUnsavedEditorsParams = lazyZodSchema(() =>
  z
    .object({
      worktreeIds: z.array(z.string().min(1).max(4096)).max(5000),
      /** One per client window: windows sharing a socket each keep their own report. */
      reporterId: z.string().min(1).max(128).optional()
    })
    .strict()
)

/** One settings view reading the host's Codex history size; the host stops a walk no view still waits for. */
export const WorkspaceCleanupCodexHistoryDiskUsageParams = lazyZodSchema(() =>
  z
    .object({ consumerId: z.string().min(1).max(128).optional() })
    .strict()
    .default({})
)

/** That view stopped waiting (closed, hidden or switched host) before its size arrived. */
export const WorkspaceCleanupReleaseCodexHistoryDiskUsageParams = lazyZodSchema(() =>
  z.object({ consumerId: z.string().min(1).max(128) }).strict()
)
