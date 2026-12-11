import { expect, it } from 'vitest'
import { localMultiRepoFolderRuntimePreference } from './folder-workspace-runtime-preference'
import { multiRepoFolder, multiRepoFolderState } from './multi-repo-folder.test-fixture'

const windows = { kind: 'windows-host' } as const
const project = (
  id: string,
  pref?: { kind: 'windows-host' } | { kind: 'wsl'; distro: string; git?: 'windows-host' }
) => ({
  id,
  sourceRepoIds: [id],
  ...(pref ? { localWindowsRuntimePreference: pref } : {})
})
const preference = (projects: ReturnType<typeof project>[], state = multiRepoFolderState) =>
  localMultiRepoFolderRuntimePreference(state, projects, multiRepoFolder.id)?.preference ?? null

it('keeps a runtime every repo of a multi-repo folder chose, and otherwise inherits the default', () => {
  expect(preference([project('a', windows), project('b', windows)])).toEqual(windows)
  expect(
    preference([project('a', windows), project('b', { kind: 'wsl', distro: 'Ubuntu' })])
  ).toEqual({ kind: 'inherit-global' })
  expect(preference([project('a', windows), project('b')])).toEqual({ kind: 'inherit-global' })
})

it('leaves a folder with no repos to its cwd, as before', () => {
  expect(preference([], { ...multiRepoFolderState, repos: [] })).toBeNull()
})

it('treats repos on the same WSL distro as agreeing even when only one runs Git on Windows', () => {
  const ubuntu = { kind: 'wsl', distro: 'Ubuntu' } as const
  expect(
    preference([project('a', ubuntu), project('b', { ...ubuntu, git: 'windows-host' })])
  ).toEqual(ubuntu)
})
