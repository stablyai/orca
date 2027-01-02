import type { WorktreeMeta } from '../meta-types'

export type HostedReviewLinkKey =
  | 'linkedPR'
  | 'linkedGitLabMR'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'

export const HOSTED_REVIEW_LINK_KEYS: readonly HostedReviewLinkKey[] = [
  'linkedPR',
  'linkedGitLabMR',
  'linkedBitbucketPR',
  'linkedAzureDevOpsPR',
  'linkedGiteaPR'
]

export const CLEARED_HOSTED_REVIEW_SELECTION_UPDATES: Pick<WorktreeMeta, HostedReviewLinkKey> = {
  linkedPR: null,
  linkedGitLabMR: null,
  linkedBitbucketPR: null,
  linkedAzureDevOpsPR: null,
  linkedGiteaPR: null
}

/** Branch switches clear the active review and push target, preserving workspace references. */
export const CLEARED_HOSTED_REVIEW_LINK_UPDATES: Pick<
  WorktreeMeta,
  HostedReviewLinkKey | 'pushTarget'
> = {
  ...CLEARED_HOSTED_REVIEW_SELECTION_UPDATES,
  pushTarget: undefined
}

type HostedReviewLinks = Partial<Pick<WorktreeMeta, HostedReviewLinkKey>>

export function hasHostedReviewLink(links: HostedReviewLinks): boolean {
  return HOSTED_REVIEW_LINK_KEYS.some((key) => links[key] != null)
}

export function linksNewHostedReview(next: HostedReviewLinks, current?: HostedReviewLinks) {
  return HOSTED_REVIEW_LINK_KEYS.some((key) => next[key] != null && next[key] !== current?.[key])
}

export function canonicalHostedReviewBranchIdentity(branch: string): string {
  // macOS Git composes the names it is given, so a decomposed one reads back differently.
  return branch
    .replace(/^refs\/heads\//, '')
    .trim()
    .normalize('NFC')
}
