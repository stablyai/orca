import { describe, expect, it } from 'vitest'
import {
  parseLinearCustomViewInput,
  parseLinearIssueInput,
  parseLinearIssueUrlIntent
} from './links'

describe('Linear URL parsers with www.linear.app', () => {
  it('accepts www.linear.app in parseLinearIssueInput and rejects lookalike hosts', () => {
    expect(parseLinearIssueInput('https://www.linear.app/acme/issue/ENG-42/fix-login')).toEqual({
      identifier: 'ENG-42',
      organizationUrlKey: 'acme'
    })
    expect(parseLinearIssueInput('https://www.linear.app/issue/ENG-42')).toEqual({
      identifier: 'ENG-42'
    })
    expect(parseLinearIssueInput('https://notlinear.app/acme/issue/ENG-42')).toBeNull()
    expect(parseLinearIssueInput('https://www.notlinear.app/acme/issue/ENG-42')).toBeNull()
  })

  it('accepts www.linear.app in parseLinearIssueUrlIntent while rejecting non-default ports', () => {
    expect(parseLinearIssueUrlIntent('https://www.linear.app/acme/issue/ENG-42')).toEqual({
      identifier: 'ENG-42',
      organizationUrlKey: 'acme'
    })
    expect(parseLinearIssueUrlIntent('https://www.linear.app:8080/acme/issue/ENG-42')).toBeNull()
    expect(parseLinearIssueUrlIntent('https://www.notlinear.app/acme/issue/ENG-42')).toBeNull()
  })

  it('accepts www.linear.app in parseLinearCustomViewInput while rejecting non-default ports', () => {
    expect(parseLinearCustomViewInput('https://www.linear.app/acme/view/my-view-123')).toEqual({
      viewIdOrSlug: 'my-view-123',
      organizationUrlKey: 'acme'
    })
    expect(
      parseLinearCustomViewInput('https://www.linear.app:8080/acme/view/my-view-123')
    ).toBeNull()
    expect(parseLinearCustomViewInput('https://www.notlinear.app/acme/view/my-view-123')).toBeNull()
  })
})
