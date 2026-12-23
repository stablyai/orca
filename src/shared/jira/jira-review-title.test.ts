import { describe, expect, it } from 'vitest'
import { prefixJiraReviewTitle } from './jira-review-title'

describe('prefixJiraReviewTitle', () => {
  it('reads a key the title already starts with before a full-width colon', () => {
    expect(prefixJiraReviewTitle('ABC-123：修复登录问题', 'ABC-123')).toBe('ABC-123 修复登录问题')
    expect(prefixJiraReviewTitle('[abc-123]：ログインを修正', 'ABC-123')).toBe(
      'ABC-123 ログインを修正'
    )
  })
})
