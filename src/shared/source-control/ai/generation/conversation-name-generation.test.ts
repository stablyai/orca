import { expect, it } from 'vitest'
import { sanitizeGeneratedConversationName } from './conversation-name-generation'

it('keeps complete spans in generated chat names when only the outer markup wraps the title', () => {
  expect(sanitizeGeneratedConversationName('Title: **“登录”与“注册”**')).toBe('“登录”与“注册”')
  expect(sanitizeGeneratedConversationName('``foo`` vs ``bar``')).toBe('``foo`` vs ``bar``')
  expect(sanitizeGeneratedConversationName('`(`与`)`')).toBe('`(`与`)`')
})
