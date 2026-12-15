import { describe, expect, it } from 'vitest'
import type { LocalBaseBranchGit } from './local-base-branch-fast-forward'
import { syncLocalBaseBranchToRemote } from './local-base-branch-sync'

function failingGit(stderr: string): LocalBaseBranchGit {
  return {
    exec: async () => {
      throw Object.assign(new Error('git failed'), { stderr })
    },
    readBranchUse: async () => ({ reserved: false }),
    updateRefUnlessInUse: async () => true
  }
}

describe('syncLocalBaseBranchToRemote failure details', () => {
  it('keeps the capped git output well formed when the cut falls inside an emoji', async () => {
    const gitOutput = `${'a'.repeat(1999)}😀tail`
    const result = await syncLocalBaseBranchToRemote(failingGit(gitOutput), '/repo', {
      localBranch: 'main',
      localOid: 'a'.repeat(40),
      remoteOid: 'b'.repeat(40),
      remoteTrackingRef: 'refs/remotes/origin/main'
    })

    expect(result).toEqual({ status: 'failed', reason: 'error', gitOutput: 'a'.repeat(1999) })
  })
})
