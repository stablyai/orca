import { expect, it } from 'vitest'
import {
  getProvenWorkspaceReferenceIdentity,
  matchesWorkspaceReferenceQuery,
  parseWorkspaceReferenceQuery,
  parseWorkspaceReferenceUrl
} from './workspace-reference-identity'

it('round-trips a Gitea subpath review without crossing its port, base path or provider', () => {
  const reference = parseWorkspaceReferenceUrl(
    'https://Forge.Example:8443/gitea/Team/Project/pulls/099/files?view=split#review',
    'gitea'
  )
  expect(reference).toEqual({
    provider: 'gitea',
    type: 'pr',
    number: 99,
    url: 'https://forge.example:8443/gitea/Team/Project/pulls/99'
  })
  expect(getProvenWorkspaceReferenceIdentity(reference)).toBe(
    '["gitea","pr","forge.example:8443","/gitea/team/project/pulls/99"]'
  )
  const query = parseWorkspaceReferenceQuery(
    'https://forge.example:8443/gitea/team/project/pulls/99'
  )
  expect(matchesWorkspaceReferenceQuery(reference, query)).toBe(true)
  expect(
    matchesWorkspaceReferenceQuery(
      { ...reference, url: 'https://forge.example:9443/gitea/Team/Project/pulls/99' },
      query
    )
  ).toBe(false)
  expect(
    matchesWorkspaceReferenceQuery(
      { ...reference, url: 'https://forge.example:8443/other/Team/Project/pulls/99' },
      query
    )
  ).toBe(false)
  expect(() =>
    parseWorkspaceReferenceUrl('https://forge.example:8443/gitea/team/project/pulls/99', 'github')
  ).toThrow('The reference URL does not match its provider.')
  expect(() =>
    parseWorkspaceReferenceUrl('https://github.com/gitea/team/project/pulls/99', 'gitea')
  ).toThrow('The reference URL does not match its provider.')
  expect(
    parseWorkspaceReferenceUrl('https://github.com/team/project/pull/99/files/pulls/1')
  ).toEqual({
    provider: 'github',
    type: 'pr',
    number: 99,
    url: 'https://github.com/team/project/pull/99'
  })
})

it('keeps Gitea installation-prefix case while matching repository-coordinate aliases', () => {
  const reference = parseWorkspaceReferenceUrl(
    'https://forge.example/Forge/Team/Project/pulls/99',
    'gitea'
  )
  const alias = parseWorkspaceReferenceQuery('https://forge.example/Forge/team/project/pulls/99')
  const otherInstallation = parseWorkspaceReferenceQuery(
    'https://forge.example/forge/team/project/pulls/99'
  )
  expect(matchesWorkspaceReferenceQuery(reference, alias)).toBe(true)
  expect(matchesWorkspaceReferenceQuery(reference, otherInstallation)).toBe(false)
})
