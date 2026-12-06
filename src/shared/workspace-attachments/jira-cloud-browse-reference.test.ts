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
})
