import type { GitDiffResult } from './git-diff-compare-types'
import { remoteRpcResultExceedsContentBudget } from '../../remote-runtime/rpc/remote-rpc-content-budget'

export const GIT_DIFF_TOO_LARGE_CODE = 'diff_too_large'
// A desktop control socket reads staged replies only for these calls, never for its streams.
export const GIT_DIFF_STAGED_REPLY_CLIENT_CAPABILITY = 'git.diff.staged-reply.v1'

export function readsStagedGitDiff(method: string, capabilities?: readonly string[]): boolean {
  return (
    (method === 'git.diff' || method === 'git.branchDiff' || method === 'git.commitDiff') &&
    capabilities?.includes(GIT_DIFF_STAGED_REPLY_CLIENT_CAPABILITY) === true
  )
}

const GIT_DIFF_CONTENT_FIELDS = ['originalContent', 'modifiedContent'] as const

/** Whether the complete diff result exceeds `maxBytes` once JSON-encoded. */
export function gitDiffExceedsTransportBudget(result: GitDiffResult, maxBytes: number): boolean {
  return remoteRpcResultExceedsContentBudget(result, maxBytes, GIT_DIFF_CONTENT_FIELDS)
}

/** `maxBytes === undefined` means uncapped: local and in-process callers keep full fidelity. */
export function assertGitDiffWithinTransportBudget<T extends GitDiffResult>(
  result: T,
  maxBytes: number | undefined
): T {
  if (maxBytes === undefined || !gitDiffExceedsTransportBudget(result, maxBytes)) {
    return result
  }
  throw Object.assign(new Error('This diff is too large to open over a remote connection.'), {
    code: GIT_DIFF_TOO_LARGE_CODE,
    data: { maxBytes }
  })
}
