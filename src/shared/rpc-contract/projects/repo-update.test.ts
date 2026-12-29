import { describe, expect, it } from 'vitest'
import { RepoUpdate } from './repo-params'
import { REPO_UPDATE_CHECKS, sanitizeRepoUpdate } from './repo-update'

const UNCHECKED = [
  'displayName',
  'hookSettings',
  'kind',
  'projectGroupId',
  'projectGroupOrder',
  'workspaceCleanupPolicy'
]

const all = (keys: string[], value: unknown): Record<string, unknown> =>
  Object.fromEntries(keys.map((key) => [key, value]))

const sanitizeEveryField = (value: unknown): Record<string, unknown> => {
  const { editorFormatter: _throwsWhenMalformed, ...fields } = REPO_UPDATE_CHECKS
  return sanitizeRepoUpdate(all(Object.keys(fields), value))
}

it('preserves an explicit empty display name in a repo update RPC', () => {
  // Why: the RPC dropped '' so clearing a paired project's name kept its last character.
  const { updates } = RepoUpdate.parse({ repo: 'id:app', updates: { displayName: '' } })
  expect(updates.displayName).toBe('')
})

// A field kept as undefined or null here deletes the saved value.
describe('which project fields an update may clear', () => {
  it('clears these on undefined and leaves the rest as saved', () => {
    expect(sanitizeEveryField(undefined)).toStrictEqual(
      all(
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
        ],
        undefined
      )
    )
    expect(sanitizeRepoUpdate({ editorFormatter: undefined })).toStrictEqual({
      editorFormatter: undefined
    })
  })

  it('clears these on null and leaves the rest as saved', () => {
    expect(sanitizeEveryField(null)).toStrictEqual({
      ...all(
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
          'upstream'
        ],
        null
      ),
      // The store clears a base branch only on undefined; null itself would be saved.
      worktreeBaseRef: undefined
    })
  })

  it('clears the worktree location when it is blank', () => {
    expect(sanitizeRepoUpdate({ worktreeBasePath: '  ' })).toStrictEqual({
      worktreeBasePath: undefined
    })
  })

  it('never clears or replaces a saved value with a malformed one', () => {
    expect(sanitizeEveryField(true)).toStrictEqual(all(UNCHECKED, true))
    expect(() => sanitizeRepoUpdate({ editorFormatter: 7 })).toThrow()
  })
})
