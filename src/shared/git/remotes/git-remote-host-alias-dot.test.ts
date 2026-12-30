import { expect, it } from 'vitest'
import { foldComparableGitHubHost, foldComparableGitLabHost } from './git-remote-host-alias'

it('folds a root-dot FQDN host to the same forge alias', () => {
  expect(foldComparableGitHubHost('WWW.GitHub.com.')).toBe('github.com')
  expect(foldComparableGitLabHost('gitlab.com.')).toBe('gitlab.com')
})
