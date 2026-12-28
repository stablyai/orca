import { expect, it } from 'vitest'
import { parseLinearIssueInput } from './links'

it('rejects Linear issue URLs with credentials, ports, or encoded organization separators', () => {
  expect(parseLinearIssueInput('https://linear.app/acme/issue/ENG-1')).toEqual({
    identifier: 'ENG-1',
    organizationUrlKey: 'acme'
  })
  expect(parseLinearIssueInput('https://user:pass@linear.app/acme/issue/ENG-1')).toBeNull()
  expect(parseLinearIssueInput('https://linear.app:444/acme/issue/ENG-1')).toBeNull()
  expect(parseLinearIssueInput('https://linear.app/acme%2Fother/issue/ENG-1')).toBeNull()
})
