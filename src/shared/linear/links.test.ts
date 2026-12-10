import { describe, expect, it } from 'vitest'
import {
  buildLinearIssueLinkUpdates,
  getLinearOrganizationUrlKeyFromIssueUrl,
  parseLinearIssueInput,
  parseLinearIssueUrlIntent
} from './links'

describe('linear links', () => {
  it('omits organizationUrlKey for org-less Linear issue short URLs', () => {
    expect(parseLinearIssueInput('https://linear.app/issue/eng-123')).toEqual({
      identifier: 'ENG-123'
    })
    expect(parseLinearIssueInput('https://linear.app/issue/ENG-123/fix-login')).toEqual({
      identifier: 'ENG-123'
    })
    expect(buildLinearIssueLinkUpdates('https://linear.app/issue/ENG-123')).toEqual({
      linkedLinearIssue: 'ENG-123',
      linkedLinearIssueWorkspaceId: null,
      linkedLinearIssueOrganizationUrlKey: null
    })
  })

  it('preserves organizationUrlKey for org-scoped Linear issue URLs', () => {
    expect(parseLinearIssueInput('https://linear.app/acme/issue/eng-123/fix-login')).toEqual({
      identifier: 'ENG-123',
      organizationUrlKey: 'acme'
    })
    expect(buildLinearIssueLinkUpdates('https://linear.app/acme/issue/ENG-123')).toEqual({
      linkedLinearIssue: 'ENG-123',
      linkedLinearIssueWorkspaceId: null,
      linkedLinearIssueOrganizationUrlKey: 'acme'
    })
  })

  it('extracts organizationUrlKey only from HTTP(S) org-scoped Linear URLs', () => {
    expect(getLinearOrganizationUrlKeyFromIssueUrl('https://linear.app/acme/issue/ENG-123')).toBe(
      'acme'
    )
    expect(
      getLinearOrganizationUrlKeyFromIssueUrl('https://linear.app/acme%20co/issue/ENG-123')
    ).toBe('acme co')
    expect(getLinearOrganizationUrlKeyFromIssueUrl('https://linear.app/issue/ENG-123')).toBeNull()
    expect(getLinearOrganizationUrlKeyFromIssueUrl('https://linear.app/ISSUE/ENG-123')).toBeNull()
    expect(
      getLinearOrganizationUrlKeyFromIssueUrl('file://linear.app/acme/issue/ENG-123')
    ).toBeNull()
    expect(
      getLinearOrganizationUrlKeyFromIssueUrl('ftp://linear.app/acme/issue/ENG-123')
    ).toBeNull()
  })

  it('rejects credentials and non-default ports like parseLinearIssueUrlIntent', () => {
    for (const url of [
      'https://linear.app:8443/acme/issue/ENG-123',
      'https://evil@linear.app/acme/issue/ENG-123',
      'https://evil:secret@linear.app/acme/issue/ENG-123'
    ]) {
      expect(parseLinearIssueInput(url)).toBeNull()
      expect(parseLinearIssueUrlIntent(url)).toBeNull()
      expect(getLinearOrganizationUrlKeyFromIssueUrl(url)).toBeNull()
    }
    // The default port for the scheme stays valid.
    expect(parseLinearIssueInput('https://linear.app:443/acme/issue/ENG-123')).toEqual({
      identifier: 'ENG-123',
      organizationUrlKey: 'acme'
    })
  })
})
