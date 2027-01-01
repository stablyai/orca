import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WorktreeSelector } from './git-params'
import { OptionalTuiAgent } from '../workspaces/worktree-params'

// Shapes only: the host re-validates every path and changelist before it reaches a p4 argv.

/** The caller's Settings > Perforce; the host normalizes them and keeps its own p4 path and client. */
const ClientPerforceSettings = lazyZodSchema(() => z.unknown().optional())

const FilePaths = lazyZodSchema(() =>
  z.array(z.string().min(1, 'Missing file path')).min(1, 'Missing file paths')
)
const ChangelistId = lazyZodSchema(() => z.number().int().positive())
const ChangelistTarget = lazyZodSchema(() => z.union([z.literal('default'), ChangelistId]))

export const PerforceWorktree = lazyZodSchema(() =>
  WorktreeSelector.extend({ settings: ClientPerforceSettings })
)

export const PerforceStatus = lazyZodSchema(() =>
  PerforceWorktree.extend({ waitForUnopened: z.boolean().optional() })
)

export const PerforceHistory = lazyZodSchema(() =>
  PerforceWorktree.extend({
    limit: z.number().int().min(1).max(200).optional()
  })
)

export const PerforceFile = lazyZodSchema(() =>
  PerforceWorktree.extend({
    filePath: z.string().min(1, 'Missing file path')
  })
)

export const PerforceFiles = lazyZodSchema(() => PerforceWorktree.extend({ filePaths: FilePaths }))

export const PerforceDiscard = lazyZodSchema(() =>
  PerforceWorktree.extend({
    entries: z
      .array(z.object({ path: z.string().min(1), group: z.string(), action: z.string() }))
      .min(1)
  })
)

export const PerforceSubmit = lazyZodSchema(() =>
  PerforceWorktree.extend({
    changelist: ChangelistTarget,
    message: z.string().optional()
  })
)

export const PerforceChangelist = lazyZodSchema(() =>
  PerforceWorktree.extend({ changelist: ChangelistId })
)

export const PerforceUnshelveFrom = lazyZodSchema(() =>
  PerforceWorktree.extend({
    sourceChangelist: ChangelistId,
    changelist: ChangelistTarget
  })
)

export const PerforceChangelistFiles = lazyZodSchema(() =>
  PerforceChangelist.extend({ filePaths: FilePaths })
)

export const PerforceShelvedFiles = lazyZodSchema(() =>
  PerforceChangelist.extend({
    depotPaths: z.array(z.string().min(1)).min(1)
  })
)

export const PerforceCreateChangelist = lazyZodSchema(() =>
  PerforceWorktree.extend({
    description: z.string(),
    filePaths: z.array(z.string().min(1))
  })
)

export const PerforceEditDescription = lazyZodSchema(() =>
  PerforceChangelist.extend({ description: z.string() })
)

export const PerforceMoveToChangelist = lazyZodSchema(() =>
  PerforceWorktree.extend({
    filePaths: FilePaths,
    changelist: ChangelistTarget
  })
)

/** The client's agent choices ride along like git.generateCommitMessage's; unset ones are the host's. */
export const PerforceGenerateDescription = lazyZodSchema(() =>
  PerforceWorktree.extend({
    changelist: z.union([z.literal('default'), z.literal('new'), ChangelistId]),
    filePaths: FilePaths,
    agentCmdOverrides: z.record(z.string(), z.string()).optional(),
    defaultTuiAgent: OptionalTuiAgent.nullable()
  })
)

/** A Perforce folder project, for its copy operations; `repo` is a repo selector (`id:<repoId>`). */
export const PerforceProject = lazyZodSchema(() =>
  z.object({
    repo: z.string().trim().min(1, 'Missing project selector'),
    settings: ClientPerforceSettings
  })
)

export const PerforceCopy = lazyZodSchema(() =>
  PerforceProject.extend({ name: z.string().min(1, 'Missing copy name') })
)

export const PerforceCopyUp = lazyZodSchema(() =>
  PerforceCopy.extend({
    description: z.string().optional(),
    reviewedHead: z.number().int().nonnegative().optional()
  })
)

export const PerforceRemoveCopy = lazyZodSchema(() =>
  PerforceCopy.extend({
    revertOpenFiles: z.boolean().optional(),
    deleteShelves: z.boolean().optional(),
    endHolders: z
      .array(z.object({ pid: z.number().int().positive(), startedAt: z.number().nullable() }))
      .optional()
  })
)
