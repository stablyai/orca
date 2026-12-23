import { describe, expect, it } from 'vitest'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from './workspace-reference-identity'

describe('Jira Cloud reference URLs', () => {
  it('treats /jira/browse and /browse links for one issue as the same reference', () => {
    const site = 'https://acme.atlassian.net'
    const jiraBrowse = parseWorkspaceReferenceUrl(`${site}/jira/browse/ENG-42`)
    const browse = parseWorkspaceReferenceUrl(`${site}/browse/ENG-42`)
    expect(getWorkspaceReferenceIdentity(jiraBrowse)).toBe(getWorkspaceReferenceIdentity(browse))
  })

  it.each([
    'https://acme.atlassian.net/jira/software/c/projects/ENG/boards/1?selectedIssue=ENG-42',
    'https://acme.atlassian.net/jira/software/c/projects/ENG/issues/ENG-42',
    'https://acme.atlassian.net/browse/ENG-42//'
  ])('keeps the issue from the board, issue view or browse link %s', (link) => {
    expect(parseWorkspaceReferenceUrl(link)).toEqual({
      provider: 'jira',
      type: 'issue',
      number: 0,
      identifier: 'ENG-42',
      jiraIdentifier: 'ENG-42',
      url: 'https://acme.atlassian.net/browse/ENG-42'
    })
  })

  it('does not read a board link without a selected issue as a reference', () => {
    expect(() =>
      parseWorkspaceReferenceUrl('https://acme.atlassian.net/jira/software/c/projects/ENG/boards/1')
    ).toThrow()
  })
})
