import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString, requiredString } from '../rpc-param-primitives'
import { OptionalGitAdmissionTier } from './git-admission-tier-params'

export const HostedReviewDetectProvider = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector')
  })
)

export const HostedReviewForBranch = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector'),
    branch: requiredString('Missing branch'),
    taskFolderWorktreeId: z.string().min(1).optional(),
    force: z.boolean().optional(),
    userRefresh: z.boolean().optional(),
    reportReadOutcome: z.boolean().optional(),
    admissionTier: OptionalGitAdmissionTier,
    currentHeadOid: z.string().nullable().optional(),
    // Only the caller's selected worktree; the host caps how many earn the fast tier.
    active: z.boolean().optional(),
    linkedGitHubPR: z.number().int().positive().nullable().optional(),
    fallbackGitHubPR: z.number().int().positive().nullable().optional(),
    linkedGitLabMR: z.number().int().positive().nullable().optional(),
    linkedBitbucketPR: z.number().int().positive().nullable().optional(),
    linkedAzureDevOpsPR: z.number().int().positive().nullable().optional(),
    linkedGiteaPR: z.number().int().positive().nullable().optional(),
    /** A user's Refresh, which may start a stopped WSL distro; older hosts drop it. */
    wakeWslDistro: OptionalBoolean
  })
)

export const HostedReviewCreationEligibility = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector'),
    worktree: z.string().min(1, 'Missing worktree selector').optional(),
    branch: requiredString('Missing branch'),
    base: z.string().nullable().optional(),
    hasUncommittedChanges: z.boolean().optional(),
    hasUpstream: z.boolean().optional(),
    ahead: z.number().int().nonnegative().optional(),
    behind: z.number().int().nonnegative().optional(),
    linkedGitHubPR: z.number().int().positive().nullable().optional(),
    fallbackGitHubPR: z.number().int().positive().nullable().optional(),
    linkedGitLabMR: z.number().int().positive().nullable().optional(),
    linkedBitbucketPR: z.number().int().positive().nullable().optional(),
    linkedAzureDevOpsPR: z.number().int().positive().nullable().optional(),
    linkedGiteaPR: z.number().int().positive().nullable().optional(),
    currentHeadOid: z.string().nullable().optional(),
    /** The user's Create PR; older hosts drop it. */
    wakeWslDistro: OptionalBoolean,
    sendsTargetRepo: OptionalBoolean,
    /** Answer with the repo's review template as `body`; older hosts drop it. */
    includeTemplate: OptionalBoolean
  })
)

export const HostedReviewCreate = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector'),
    worktree: z.string().min(1, 'Missing worktree selector').optional(),
    // Keep provider open: clients echo a newer host’s eligibility token; the handler refuses unsupported providers.
    provider: z.string(),
    base: requiredString('Missing base branch'),
    head: z.string().optional(),
    title: requiredString('Missing title'),
    body: z.string().optional(),
    draft: z.boolean().optional(),
    useTemplate: z.boolean().optional(),
    targetRepo: z.string().optional()
  })
)

export const HostedReviewProperties = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repository ID'),
    target: z.discriminatedUnion('provider', [
      z.object({
        provider: z.literal('github'),
        number: z.number().int().positive(),
        prRepo: z.object({
          host: requiredString('Missing GitHub host'),
          owner: requiredString('Missing GitHub owner'),
          repo: requiredString('Missing GitHub repository')
        })
      }),
      z.object({
        provider: z.literal('gitlab'),
        number: z.number().int().positive(),
        projectRef: z.object({
          host: requiredString('Missing GitLab host'),
          path: requiredString('Missing GitLab project path'),
          subfolder: OptionalString
        })
      })
    ])
  })
)

export type HostedReviewPropertiesParams = z.infer<typeof HostedReviewProperties>

/** A provider label with its color as the provider sends it (GitHub hex without '#', GitLab with). */
export type HostedReviewLabel = { name: string; color: string }

export type HostedReviewReviewState =
  | 'APPROVED'
  | 'CHANGES_REQUESTED'
  | 'COMMENTED'
  | 'DISMISSED'
  | 'PENDING'

/** People and teams on the review: current requests (removable) and everyone who reviewed. */
export type HostedReviewReviewer =
  | {
      kind: 'user'
      login: string
      avatarUrl: string
      /** GitLab user id, needed for its full-replacement reviewer writes. */
      id?: number
      requested: boolean
      state: HostedReviewReviewState | null
    }
  | { kind: 'team'; slug: string; combinedSlug: string; requested: true; state: null }

export type HostedReviewReviewerCandidates = {
  users: { login: string; avatarUrl: string; id?: number }[]
  /** Null when the provider can't list teams for this viewer, not when there are none. */
  teams: { slug: string; combinedSlug: string }[] | null
}

export type HostedReviewPropertiesResult = {
  /** Applied labels; absent from older servers or when the provider's list was incomplete. */
  labels?: HostedReviewLabel[]
  /** One coherent reviewer snapshot; absent from older servers or when a list was incomplete. */
  reviewers?: HostedReviewReviewer[]
  /** GitHub's overall decision, read with the reviewers so the two always agree. */
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  author?: string | null
  canClose: boolean
  canReopen: boolean
  canChangeDraft: boolean
  canEditLabels: boolean
  canRequestReviewers: boolean | null
  allowsMultipleReviewers: boolean
}
