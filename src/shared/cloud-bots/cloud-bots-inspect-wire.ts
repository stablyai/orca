// C1: read-only inspection (committed objects only), the review diff and workspace access
// (DESIGN 4.4.5, 5.1). Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import {
  ArtifactId,
  EpochMs,
  GitSha,
  Sha256Hex,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

// ---------------------------------------------------------------------------------------------
// Inspection (read-only, committed objects only) and workspace access
// ---------------------------------------------------------------------------------------------

/** `sha` must be one of the task's work head, approved or published SHAs. */
export const InspectQuery = z.strictObject({
  sha: GitSha,
  path: z.string().max(4_096).optional()
})

// GET .../tasks/:taskKey/inspect/tree?sha&path
export const InspectTreeResponse = z.looseObject({
  sha: GitSha,
  path: z.string(),
  entries: z.array(
    z.looseObject({
      name: z.string(),
      path: z.string(),
      type: openEnum(['blob', 'tree', 'commit', 'symlink']),
      size: z.number().int().nonnegative().optional()
    })
  ),
  truncated: z.boolean()
})

// GET .../tasks/:taskKey/inspect/blob?sha&path
export const InspectBlobResponse = z.looseObject({
  sha: GitSha,
  path: z.string(),
  size: z.number().int().nonnegative(),
  encoding: openEnum(['utf8', 'base64']),
  content: z.string(),
  truncated: z.boolean()
})

// GET .../tasks/:taskKey/review-diff
export const ReviewDiffResponse = z.looseObject({
  reviewId: z.string(),
  baseSha: GitSha,
  headSha: GitSha,
  diffSha256: Sha256Hex,
  filesChanged: z.number().int().nonnegative(),
  files: z.array(
    z.looseObject({
      path: z.string(),
      previousPath: z.string().optional(),
      status: openEnum([
        'added',
        'modified',
        'removed',
        'renamed',
        'copied',
        'changed',
        'unchanged'
      ]),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      patch: z.string().optional()
    })
  ),
  artifactId: ArtifactId.optional()
})

// POST /v1/cloud-bots/runs/:runId/workspaces/:workspaceId/access
// Only an `operate` holder with an active takeover gets an assertion (DESIGN 4.4.5). With `sandboxId`:
// the read-only open of a kept old disk (`open_saved_work`, DESIGN 13.19), for the person whose work was
// saved there only (`inspect` is enough).
export const WorkspaceAccessRequest = z.strictObject({
  v: WireVersion,
  action: z.enum(['open', 'grant', 'wake', 'lease']),
  sandboxId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional()
})
export const WorkspaceAccessResponse = z.looseObject({
  assertion: z.string().min(1),
  expiresAt: EpochMs,
  /** The bot-class sandbox the assertion is bound to. */
  sandboxId: z.string().optional()
})
