import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Optional client-supplied scan identifier so cancellation targets a single scan without racing a retry. */
export const WorkspaceSpaceScanParams = lazyZodSchema(() =>
  z
    .object({ scanId: z.string().min(1).max(256).optional() })
    .strict()
    .default({})
)

/** Pull-based page request for cached or completed large workspace-space analyses. */
export const WorkspaceSpaceAnalysisPageParams = lazyZodSchema(() =>
  z
    .object({
      analysisId: z.string().min(1).max(128).optional(),
      repoOffset: z.number().int().min(0).optional(),
      worktreeOffset: z.number().int().min(0).optional()
    })
    .strict()
    .default({})
)
