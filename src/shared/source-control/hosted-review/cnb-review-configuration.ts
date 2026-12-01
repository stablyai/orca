import type { HostedReviewForBranchArgs } from './hosted-review-contracts'

export type CnbReviewConfiguration = {
  repo: string
  protected: boolean
  hasToken: boolean
}

export type CnbReviewFilesArgs = Pick<
  HostedReviewForBranchArgs,
  'repoPath' | 'repoId' | 'repoOwnerExecutionHostId'
> & {
  worktreePath: string
  number: number
  reviewUrl: string
}

export type CnbReviewFile = { filename: string; status: string }

export type CnbReviewApi = {
  configuration: () => Promise<CnbReviewConfiguration>
  setRepository: (repo: string) => Promise<void>
  setToken: (token: string | null) => Promise<void>
  scopes: () => Promise<string[]>
  files: (args: CnbReviewFilesArgs) => Promise<CnbReviewFile[]>
}

export function normalizeCnbReviewRepository(input: string): string | null {
  const repo = input
    .trim()
    .replace(/^https:\/\/cnb\.cool\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  if (repo.length > 500) {
    return null
  }
  const parts = repo.split('/')
  return parts.length >= 2 &&
    parts.every((p) => /^[\p{L}\p{N}_.-]+$/u.test(p) && !['.', '..', '-'].includes(p))
    ? repo
    : null
}
