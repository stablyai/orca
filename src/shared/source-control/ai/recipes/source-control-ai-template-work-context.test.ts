import { describe, expect, it } from 'vitest'
import { missingWorkContextFailureCode } from './source-control-ai-template-work-context'

describe('missingWorkContextFailureCode', () => {
  it('accepts undefined and every placeholder spelling supported by the template renderer', () => {
    expect(missingWorkContextFailureCode('commitMessage', undefined)).toBeNull()
    expect(missingWorkContextFailureCode('commitMessage', '{basePrompt}')).toBeNull()
    expect(
      missingWorkContextFailureCode('commitMessage', 'Use Conventional Commits.\n{ stagedFiles }')
    ).toBeNull()
    expect(missingWorkContextFailureCode('commitMessage', 'Diff:\n{{stagedPatch}}')).toBeNull()
    expect(missingWorkContextFailureCode('pullRequest', 'Changes:\n{{ patch }}')).toBeNull()
    expect(missingWorkContextFailureCode('branchName', 'Task: {firstPrompt}')).toBeNull()
  })

  it('rejects templates that reference no work-context variable for each action', () => {
    expect(
      missingWorkContextFailureCode('commitMessage', 'Branch {branch}. Fixes #{linkedIssue}')
    ).toBe('commandTemplateMissingCommitContext')
    expect(missingWorkContextFailureCode('pullRequest', 'Base {baseBranch}')).toBe(
      'commandTemplateMissingPullRequestContext'
    )
    expect(missingWorkContextFailureCode('branchName', 'Name: {assistantMessage}')).toBe(
      'commandTemplateMissingBranchContext'
    )
  })

  it('rejects cross-action, misspelled, bare, and sentinel-colliding templates', () => {
    expect(missingWorkContextFailureCode('commitMessage', '{patch}')).toBe(
      'commandTemplateMissingCommitContext'
    )
    expect(missingWorkContextFailureCode('pullRequest', '{stagedPatch}')).toBe(
      'commandTemplateMissingPullRequestContext'
    )
    expect(missingWorkContextFailureCode('commitMessage', '{stagedPatches} stagedPatch')).toBe(
      'commandTemplateMissingCommitContext'
    )
    expect(
      missingWorkContextFailureCode(
        'commitMessage',
        'Static text \u0000 \u0000orca-work-context\u0000'
      )
    ).toBe('commandTemplateMissingCommitContext')
  })
})
