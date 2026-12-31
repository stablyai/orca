import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { GitPushTargetParam } from './git-params'
import { WorktreeSelector } from './git-core-params'

export const GitTaskFolderStatus = lazyZodSchema(() =>
  WorktreeSelector.extend({
    memberRootPath: z.string().min(1).optional(),
    includeStatusTokens: z.boolean().optional(),
    /** The user's Refresh, which may start stopped member distros; older hosts drop it. */
    wakeWslDistro: z.boolean().optional()
  })
)

// Member paths are only matched against the host's own Task Folder metadata, never run as given.
export const GitTaskFolderMember = lazyZodSchema(() =>
  WorktreeSelector.extend({
    expectedStatus: z.string().optional(),
    memberRootPath: z.string().min(1, 'Missing member repository path')
  })
)

export const GitTaskFolderCommitMember = lazyZodSchema(() =>
  GitTaskFolderMember.extend({
    message: z.string().min(1, 'Missing commit message'),
    selectedPaths: z.array(z.string().min(1)).optional(),
    stageAllIfIndexEmpty: z.boolean().optional()
  })
)

export const GitTaskFolderMemberDiff = lazyZodSchema(() =>
  GitTaskFolderMember.extend({
    filePath: z.string().min(1, 'Missing file path'),
    oldPath: z.string().min(1).optional(),
    untracked: z.boolean().optional(),
    /** The user's open or Retry of the diff, which may start a stopped WSL distro; older hosts drop it. */
    wakeWslDistro: z.boolean().optional()
  })
)

export const GitTaskFolderPushMember = lazyZodSchema(() =>
  GitTaskFolderMember.extend({
    pushTarget: GitPushTargetParam.optional(),
    // Older hosts reject the structured lease instead of silently dropping the reviewed tip.
    forceWithLease: z
      .union([
        z.boolean(),
        z.object({ upstreamName: z.string().min(1), upstreamOid: z.string().min(1) })
      ])
      .optional(),
    setUpstream: z.boolean().optional()
  })
)
