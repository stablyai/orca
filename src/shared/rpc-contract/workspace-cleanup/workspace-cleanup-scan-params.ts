import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  WorkspaceCleanupScanProgress,
  WorkspaceCleanupScanResult
} from '../../workspace-cleanup/workspace-cleanup'
import { WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT } from '../../workspace-cleanup/workspace-cleanup'

const WorktreeIdList = (max: number) => z.array(z.string().min(1).max(4096)).max(max).optional()

/** The cleanup scan a client asks of the host that owns the repos; scanId keys streamed progress. */
export const WorkspaceCleanupScanParams = lazyZodSchema(() =>
  z.object({
    worktreeIds: WorktreeIdList(WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT),
    skipGitWorktreeIds: WorktreeIdList(20_000),
    includeAllWorkspaces: z.boolean().optional(),
    refreshActivity: z.boolean().optional(),
    catalogPassId: z.string().min(1).max(128).optional(),
    scanId: z.string().min(1).max(128).optional()
  })
)

/** One streamed scan update: throttled progress ticks, then the final result. */
export type WorkspaceCleanupScanStreamFrame =
  | { kind: 'progress'; progress: WorkspaceCleanupScanProgress }
  | { kind: 'result'; result: WorkspaceCleanupScanResult }
