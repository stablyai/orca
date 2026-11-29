import { describe, expect, it } from 'vitest'
import { isUnattributedSelfHostedIssueUrl } from './workspace-reference-attribution'
import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'

describe('self-hosted issue reference attribution', () => {
  it('leaves only self-hosted issue routes for the host to attribute', () => {
    expect(isUnattributedSelfHostedIssueUrl('https://git.example.com/team/app/issues/7')).toBe(true)
    expect(
      isUnattributedSelfHostedIssueUrl('https://git.example.com/gitea/team/app/issues/7')
    ).toBe(true)
    expect(isUnattributedSelfHostedIssueUrl('https://github.com/team/app/issues/7')).toBe(false)
    expect(isUnattributedSelfHostedIssueUrl('https://git.example.com/team/app/-/issues/7')).toBe(
      false
    )
    expect(isUnattributedSelfHostedIssueUrl('https://git.example.com/team/app/pulls/7')).toBe(false)
  })

  it('accepts a subpath install only for Gitea', () => {
    expect(
      parseWorkspaceReferenceUrl('https://git.example.com/gitea/team/app/issues/7/', 'gitea')
    ).toEqual({
      provider: 'gitea',
      type: 'issue',
      number: 7,
      url: 'https://git.example.com/gitea/team/app/issues/7'
    })
    expect(() =>
      parseWorkspaceReferenceUrl('https://git.example.com/gitea/team/app/issues/7', 'github')
    ).toThrow()
  })
})
