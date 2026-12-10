import { describe, expect, it } from 'vitest'
import { isWorkItemLookupText } from './work-item-lookup-text'

describe('isWorkItemLookupText', () => {
  it('classifies Linear issue URLs with the canonical parser', () => {
    for (const url of [
      'https://linear.app/acme/issue/ENG-123',
      'https://linear.app/issue/ENG-123',
      'https://linear.app/acme/issue/eng-123/fix-login'
    ]) {
      expect(isWorkItemLookupText(url)).toBe(true)
    }

    // A false positive lets shouldReplaceWorkspaceName overwrite a deliberate name.
    for (const value of [
      'https://www.linear.app/acme/issue/ENG-123',
      'https://linear.app/acme/issue/not-an-id',
      'https://linear.app/acme/ISSUE/ENG-123',
      'ENG-123'
    ]) {
      expect(isWorkItemLookupText(value)).toBe(false)
    }
  })
})
