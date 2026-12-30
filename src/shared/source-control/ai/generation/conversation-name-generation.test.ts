import { expect, it } from 'vitest'
import {
  buildConversationNamePrompt,
  sanitizeGeneratedConversationName
} from './conversation-name-generation'

it('keeps complete spans in generated chat names when only the outer markup wraps the title', () => {
  expect(sanitizeGeneratedConversationName('“登录”')).toBe('登录')
  expect(sanitizeGeneratedConversationName('`foo`')).toBe('foo')
  expect(sanitizeGeneratedConversationName('Title: **“登录”与“注册”**')).toBe('“登录”与“注册”')
  expect(sanitizeGeneratedConversationName('``foo`` vs ``bar``')).toBe('``foo`` vs ``bar``')
  expect(sanitizeGeneratedConversationName('`(`与`)`')).toBe('`(`与`)`')
})

it('asks generated chat names to follow the first request language', () => {
  const prompt = buildConversationNamePrompt({
    firstPrompt: '用 OTP 解释 FeatureId.xlsx 的 API 文档'
  })
  expect(prompt).toContain(
    'Write the title in the same language as the first request, even when the request contains English terms, acronyms, or filenames.'
  )
})
