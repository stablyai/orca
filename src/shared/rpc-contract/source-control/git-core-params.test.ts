import { describe, expect, it } from 'vitest'
import { GitBlame, GitBranchDiff, GitCommitDiff, GitDiff } from './git-core-params'

const oid = 'a'.repeat(40)
const worktree = 'id:repo::/Users/dev/app'
const filePath = 'src/app.ts'

describe('repoPath 只属于转发它的 diff 参数', () => {
  it('TC-010-1 正常：blame 与 branchDiff 的 schema 剥离 repoPath', () => {
    // Why: 这两个方法不读 repoPath，契约就不能声明它，否则插件以为传了会生效。
    const blame = GitBlame.parse({ worktree, filePath, repoPath: 'packages/cli' })
    expect(blame).not.toHaveProperty('repoPath')
    const branchDiff = GitBranchDiff.parse({
      worktree,
      filePath,
      repoPath: 'packages/cli',
      compare: { headOid: oid, mergeBase: oid }
    })
    expect(branchDiff).not.toHaveProperty('repoPath')
  })

  it('TC-010-2 正常：diff 与 commitDiff 的 schema 保留 repoPath 交给运行时', () => {
    expect(
      GitDiff.parse({ worktree, filePath, staged: true, repoPath: 'packages/cli' })
    ).toMatchObject({ repoPath: 'packages/cli' })
    expect(
      GitCommitDiff.parse({ worktree, filePath, commitOid: oid, repoPath: 'packages/cli' })
    ).toMatchObject({ repoPath: 'packages/cli' })
  })
})
