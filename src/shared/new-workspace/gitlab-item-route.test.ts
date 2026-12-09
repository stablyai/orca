import { expect, it } from 'vitest'
import { normalizeGitLabLinkQuery, parseGitLabIssueOrMRNumber } from './gitlab-links'

it('distinguishes file paths from GitLab item routes', () => {
  const project = 'https://gitlab.example/group/sub/project/-/'
  const file = 'HTTPS://gitlab.example/group/sub/project/-/blob/main/issues/12'
  expect(normalizeGitLabLinkQuery(file)).toEqual({ query: file, directNumber: null })
  expect(parseGitLabIssueOrMRNumber(`${project}issues/incident/12`)).toBe(12)
})
