import { describe, expect, it } from 'vitest'
import type { GitLabWorkItem } from '../gitlab/gitlab-types'
import { parseGitLabIssueOrMRLink } from './gitlab-links'
import { buildSmartWorkspaceUrlSourceRows } from './smart-workspace-url-source-results'

describe('parseGitLabIssueOrMRLink', () => {
  it('normalizes www.gitlab.com hosts to gitlab.com', () => {
    expect(parseGitLabIssueOrMRLink('https://www.gitlab.com/group/project/-/issues/42')).toEqual({
      slug: { host: 'gitlab.com', path: 'group/project' },
      type: 'issue',
      number: 42
    })

    expect(
      parseGitLabIssueOrMRLink('https://WWW.GITLAB.COM/group/sub/project/-/merge_requests/15')
    ).toEqual({
      slug: { host: 'gitlab.com', path: 'group/sub/project' },
      type: 'mr',
      number: 15
    })

    expect(
      parseGitLabIssueOrMRLink('https://www.gitlab.com/group/project/-/work_items/7')
    ).toEqual({
      slug: { host: 'gitlab.com', path: 'group/project' },
      type: 'issue',
      number: 7
    })

    expect(
      parseGitLabIssueOrMRLink('https://www.gitlab.com/group/project/-/issues/incident/9')
    ).toEqual({
      slug: { host: 'gitlab.com', path: 'group/project' },
      type: 'issue',
      number: 9
    })
  })

  it('preserves self-hosted GitLab hosts and non-default ports', () => {
    expect(
      parseGitLabIssueOrMRLink('https://www.gitlab.example.com/group/project/-/issues/12')
    ).toEqual({
      slug: { host: 'www.gitlab.example.com', path: 'group/project' },
      type: 'issue',
      number: 12
    })

    expect(
      parseGitLabIssueOrMRLink('https://gitlab.example.com:8443/group/project/-/merge_requests/3')
    ).toEqual({
      slug: { host: 'gitlab.example.com:8443', path: 'group/project' },
      type: 'mr',
      number: 3
    })

    expect(
      parseGitLabIssueOrMRLink('https://www.gitlab.com:8443/group/project/-/issues/5')
    ).toEqual({
      slug: { host: 'www.gitlab.com:8443', path: 'group/project' },
      type: 'issue',
      number: 5
    })
  })

  it('matches canonical gitlab.com items when pasting a www.gitlab.com URL', () => {
    const pastedUrl = 'https://www.gitlab.com/group/project/-/issues/42'
    const item: GitLabWorkItem = {
      id: 'issue-42',
      repoId: 'repo-1',
      type: 'issue',
      number: 42,
      title: 'Fix www.gitlab.com host matching',
      state: 'opened',
      url: 'https://gitlab.com/group/project/-/issues/42',
      labels: [],
      updatedAt: '2026-12-25T00:00:00Z',
      author: 'alice'
    }

    const rows = buildSmartWorkspaceUrlSourceRows({
      githubItems: [],
      gitlabAvailable: true,
      gitlabItems: [item],
      gitlabUrlIntent: parseGitLabIssueOrMRLink(pastedUrl),
      linearAvailable: false,
      linearIssues: [],
      linearUrlIntentOwnsResults: false,
      mode: 'gitlab',
      resultLimit: 10,
      value: pastedUrl
    })

    expect(rows).toEqual([
      {
        kind: 'gitlab',
        value: 'gitlab-repo-1-issue-42',
        item
      }
    ])
  })
})
