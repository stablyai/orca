import { expect, it } from 'vitest'
import type { GitDiffResult } from './git-diff-compare-types'
import { fromRemoteGitDiffReply, toRemoteGitDiffReply } from './git-diff-symlink-reply'

it('keeps a symlink diff read-only for clients that predate it and intact for current ones', () => {
  const diff: GitDiffResult = {
    kind: 'text',
    originalContent: 'staging.json',
    modifiedContent: 'prod.json',
    originalIsBinary: false,
    modifiedIsBinary: false,
    modifiedIsSymlink: true
  }

  const reply = toRemoteGitDiffReply(diff)

  expect(reply).toMatchObject({ kind: 'binary', originalContent: '', modifiedContent: '' })
  expect(fromRemoteGitDiffReply(reply)).toEqual(diff)
})
