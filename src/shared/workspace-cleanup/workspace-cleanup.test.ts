import { describe, expect, it } from 'vitest'
import { getWorkspaceCleanupMergeReasons } from './workspace-cleanup'

describe('getWorkspaceCleanupMergeReasons', () => {
  it('classifies fast-forward landed branches with committed work as merged without a PR', () => {
    expect(
      getWorkspaceCleanupMergeReasons({
        headInDefaultBranch: true,
        aheadOfDefault: 0,
        branchHadCommittedWork: true
      })
    ).toEqual(['merged'])
  })

  it('keeps freshly created branches at default base as unchanged', () => {
    expect(
      getWorkspaceCleanupMergeReasons({
        headInDefaultBranch: true,
        aheadOfDefault: 0
      })
    ).toEqual(['unchanged'])
    expect(
      getWorkspaceCleanupMergeReasons({
        headInDefaultBranch: true,
        aheadOfDefault: 0,
        branchHadCommittedWork: false
      })
    ).toEqual(['unchanged'])
  })
})
