import { describe, expect, it } from 'vitest'
import { REPO_UPDATE_CHECKS, sanitizeRepoUpdate } from './repo-update'

const UNCHECKED = [
  'displayName',
  'hookSettings',
  'kind',
  'projectGroupId',
  'projectGroupOrder',
  'workspaceCleanupPolicy'
]

const sanitizeEveryField = (value: unknown): Record<string, unknown> => {
  const { editorFormatter: _throwsWhenMalformed, ...fields } = REPO_UPDATE_CHECKS
  return sanitizeRepoUpdate(Object.fromEntries(Object.keys(fields).map((key) => [key, value])))
}

// A field kept as undefined or null here deletes the saved value.
describe('which project fields an update may clear', () => {
  it('clears these on undefined and leaves the rest as saved', () => {
    expect(Object.keys(sanitizeEveryField(undefined)).toSorted()).toEqual(
      [
        ...UNCHECKED,
        'agentWorktreeVisibility',
        'browserProfileId',
        'externalWorktreeDiscoverySuppressedAt',
        'externalWorktreeInboxBaselinePaths',
        'externalWorktreeVisibility',
        'externalWorktreeVisibilityPromptDismissedAt',
        'forgottenWorktreePathsRestore',
        'ghAccount',
        'hiddenAt',
        'importedExternalWorktreePaths',
        'importedExternalWorktreePathsBase',
        'issueSourcePreference',
        'sourceControlAi',
        'symlinkPaths',
        'worktreeBasePath',
        'worktreeBaseRef'
      ].toSorted()
    )
  })

  it('clears these on null and leaves the rest as saved', () => {
    expect(Object.keys(sanitizeEveryField(null)).toSorted()).toEqual(
      [
        ...UNCHECKED,
        'agentWorktreeVisibility',
        'browserProfileId',
        'defaultJiraProject',
        'externalWorktreeDiscoverySuppressedAt',
        'externalWorktreeVisibility',
        'ghAccount',
        'hiddenAt',
        'repoIcon',
        'sourceControlAi',
        'upstream',
        'worktreeBaseRef'
      ].toSorted()
    )
  })

  it('never clears or replaces a saved value with a malformed one', () => {
    expect(Object.keys(sanitizeEveryField(true)).toSorted()).toEqual(UNCHECKED)
    expect(() => sanitizeRepoUpdate({ editorFormatter: 7 })).toThrow()
  })
})
