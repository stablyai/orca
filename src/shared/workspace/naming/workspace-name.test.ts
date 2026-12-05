import { describe, expect, it } from 'vitest'
import { getLinkedWorkItemWorkspaceName } from './workspace-name'

describe('getLinkedWorkItemWorkspaceName', () => {
  it('leads a numbered issue with #<n>, which seeds the folder and branch as <n>-<title>', () => {
    expect(
      getLinkedWorkItemWorkspaceName({
        type: 'issue',
        number: 315,
        title: 'Fix flaky login redirect',
        provider: 'github'
      })
    ).toEqual({
      displayName: '#315 Fix flaky login redirect',
      seedName: '315-fix-flaky-login-redirect'
    })
  })
})
