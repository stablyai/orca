import { expect, it } from 'vitest'
import { createLockedWorktreeRemovalError, getLockedWorktreeRemovalReason } from './removal'

it('preserves recovery instructions embedded in a Git worktree lock reason', () => {
  const reason =
    'Build in progress. Run git worktree unlock <worktree-path> from its repository, then retry deletion. Contact the release team first.'
  expect(getLockedWorktreeRemovalReason(createLockedWorktreeRemovalError(reason).message)).toBe(
    reason
  )
})
