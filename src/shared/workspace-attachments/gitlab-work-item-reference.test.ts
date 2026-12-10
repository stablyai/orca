import { describe, expect, it } from 'vitest'
import { normalizeGitRemoteUrl } from '../git/remotes/git-remote-identity'
import {
  normalizeGitLabLinkQuery,
  parseGitLabIssueOrMRLink,
  parseGitLabIssueOrMRNumber
} from '../new-workspace/gitlab-links'
import { getWorkspaceAttachmentUrlScope } from './workspace-attachment-normalization'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from './workspace-reference-identity'

const project = 'https://gitlab.example.com/group/sub/project'

describe('GitLab work item reference URLs', () => {
  it('scope work items to their own project like issues', () => {
    for (const url of [`${project}/-/work_items/1980`, `${project}/-/issues/1980`]) {
      const scope = getWorkspaceAttachmentUrlScope({
        provider: 'gitlab',
        type: 'issue',
        number: 1980,
        url
      })
      expect(normalizeGitRemoteUrl(scope)).toBe('gitlab.example.com/group/sub/project')
    }
    expect(
      getWorkspaceAttachmentUrlScope({
        provider: 'github',
        type: 'pr',
        number: 3,
        url: 'https://github.com/owner/work_items/pull/3'
      })
    ).toBe('https://github.com/owner/work_items')
  })

  it('parses work item URLs as GitLab issues', () => {
    expect(parseWorkspaceReferenceUrl(`${project}/-/work_items/1980/designs?x=1`)).toEqual({
      provider: 'gitlab',
      type: 'issue',
      number: 1980,
      url: `${project}/-/work_items/1980`
    })
  })

  it('treats issue and work item links for one iid as the same reference', () => {
    const workItem = parseWorkspaceReferenceUrl(`${project}/-/work_items/1980`)
    const issue = parseWorkspaceReferenceUrl(`${project}/-/issues/1980`)
    expect(getWorkspaceReferenceIdentity(workItem)).toBe(getWorkspaceReferenceIdentity(issue))
    expect(
      getWorkspaceReferenceIdentity(parseWorkspaceReferenceUrl(`${project}/-/merge_requests/1980`))
    ).not.toBe(getWorkspaceReferenceIdentity(issue))
  })

  it('reads incident links as the same issue, stored at its /-/issues route', () => {
    const issue = parseWorkspaceReferenceUrl(`${project}/-/issues/1980`)
    for (const url of [
      `${project}/-/issues/incident/1980/`,
      `${project}/-/issues/incident/1980/timeline?x=1`
    ]) {
      expect(parseGitLabIssueOrMRNumber(url)).toBe(1980)
      expect(parseGitLabIssueOrMRLink(url)).toEqual({
        slug: { host: 'gitlab.example.com', path: 'group/sub/project' },
        type: 'issue',
        number: 1980
      })
      const incident = parseWorkspaceReferenceUrl(url)
      expect(incident).toEqual(issue)
      expect(getWorkspaceReferenceIdentity(incident)).toBe(getWorkspaceReferenceIdentity(issue))
    }
    const incidentProject = 'https://gitlab.example.com/group/incident'
    expect(parseWorkspaceReferenceUrl(`${incidentProject}/-/issues/7`).url).toBe(
      `${incidentProject}/-/issues/7`
    )
    expect(parseGitLabIssueOrMRLink(`${incidentProject}/-/issues/7`)?.slug.path).toBe(
      'group/incident'
    )
    expect(() => parseWorkspaceReferenceUrl(`${project}/-/merge_requests/incident/1980`)).toThrow()
  })

  it('rejects non-HTTP(S) schemes and non-positive or unsafe iids', () => {
    for (const url of [
      'ftp://gitlab.example.com/group/sub/project/-/issues/1980',
      `${project}/-/issues/0`,
      `${project}/-/merge_requests/0`,
      `${project}/-/work_items/99999999999999999999`
    ]) {
      expect(parseGitLabIssueOrMRLink(url)).toBeNull()
      expect(parseGitLabIssueOrMRNumber(url)).toBeNull()
    }
    for (const reference of ['0', '#0', '!0', '99999999999999999999']) {
      expect(parseGitLabIssueOrMRNumber(reference)).toBeNull()
    }
  })

  it('keeps uppercase schemes and mixed-case incident routes on the validated path', () => {
    // An uppercase scheme must not skip parseGitLabIssueOrMRLink's project-path check.
    expect(normalizeGitLabLinkQuery('HTTPS://gitlab.com/user/-/issues/42').directNumber).toBeNull()
    expect(
      normalizeGitLabLinkQuery(`HTTPS://gitlab.example.com/group/sub/project/-/issues/42`)
        .directNumber
    ).toBe(42)
    expect(parseGitLabIssueOrMRLink(`${project}/-/Issues/Incident/1980`)?.number).toBe(1980)
  })
})
