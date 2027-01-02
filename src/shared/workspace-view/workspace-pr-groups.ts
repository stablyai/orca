// Desktop and phone share PR lanes and their order; each names them in its own language and reads state from its own cache or host row.

import type { PRGroupKey } from '../worktree/meta-types'

export type { PRGroupKey }

export const PR_GROUP_ORDER: readonly PRGroupKey[] = ['done', 'in-review', 'in-progress', 'closed']

export function getPRLaneKey(prGroup: PRGroupKey): string {
  return `pr:${prGroup}`
}

/** Missing reviews and drafts are in progress; an unknown state (empty string) is in review. */
export function getPRGroupKeyForState(state: string | null | undefined): PRGroupKey {
  switch (state?.toLowerCase()) {
    case undefined:
    case 'draft':
      return 'in-progress'
    case 'merged':
      return 'done'
    case 'closed':
      return 'closed'
    default:
      return 'in-review'
  }
}
