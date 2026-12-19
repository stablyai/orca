import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseWorkspaceReferenceUrl } from '../../workspace-attachments/workspace-reference-identity'
import {
  OptionalBoolean,
  requiredString,
  requiredStringAllowingEmpty
} from '../rpc-param-primitives'
import { OptionalGitAdmissionTier } from './git-admission-tier-params'

function isValidGitCodeReviewUrl(value: string): boolean {
  try {
    parseWorkspaceReferenceUrl(value, 'gitcode')
    return true
  } catch {
    return false
  }
}

export const HostedReviewDetectProvider = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector')
  })
)

export const HostedReviewForBranch = lazyZodSchema(() =>
  z
    .object({
      repo: requiredString('Missing repo selector'),
      branch: requiredStringAllowingEmpty('Missing branch'),
      taskFolderWorktreeId: z.string().min(1).optional(),
      force: z.boolean().optional(),
      userRefresh: z.boolean().optional(),
      reportReadOutcome: z.boolean().optional(),
      admissionTier: OptionalGitAdmissionTier,
      currentHeadOid: z.string().nullable().optional(),
      // Only the caller's selected worktree; the host caps how many earn the fast tier.
      active: z.boolean().optional(),
      linkedGitCodePRUrl: z
        .string()
        .url()
        .refine(isValidGitCodeReviewUrl, 'Expected a GitCode pull request URL.')
        .optional(),
      linkedGitHubPR: z.number().int().positive().nullable().optional(),
      fallbackGitHubPR: z.number().int().positive().nullable().optional(),
      linkedGitLabMR: z.number().int().positive().nullable().optional(),
      linkedBitbucketPR: z.number().int().positive().nullable().optional(),
      linkedAzureDevOpsPR: z.number().int().positive().nullable().optional(),
      linkedGiteaPR: z.number().int().positive().nullable().optional()
    })
    .refine(
      (params) =>
        params.branch.replace(/^refs\/heads\//, '').trim().length > 0 ||
        Boolean(params.linkedGitCodePRUrl) ||
        params.linkedGitHubPR != null ||
        params.fallbackGitHubPR != null ||
        params.linkedGitLabMR != null ||
        params.linkedBitbucketPR != null ||
        params.linkedAzureDevOpsPR != null ||
        params.linkedGiteaPR != null,
      { message: 'Missing branch', path: ['branch'] }
    )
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
    wakeWslDistro: OptionalBoolean
  })
)

export const HostedReviewCreate = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector'),
    worktree: z.string().min(1, 'Missing worktree selector').optional(),
    // Keep provider open: clients echo a newer host’s eligibility token; the handler refuses unsupported providers.
    provider: z.string(),
    repositoryRoute: z.object({ source: z.string().min(1), target: z.string().min(1) }).optional(),
    base: requiredString('Missing base branch'),
    head: z.string().optional(),
    title: requiredString('Missing title'),
    body: z.string().optional(),
    draft: z.boolean().optional(),
    useTemplate: z.boolean().optional()
  })
)

export const GitCodeConnection = lazyZodSchema(() =>
  z.object({ repoId: z.string().min(1).optional() })
)
