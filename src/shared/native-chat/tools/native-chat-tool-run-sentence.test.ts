import { describe, expect, it } from 'vitest'
import { continueNativeChatToolRunClause } from './native-chat-tool-run-sentence'

describe('continueNativeChatToolRunClause', () => {
  it('lowercases Vietnamese continuation clauses, including Đ', () => {
    expect(continueNativeChatToolRunClause('Đã chạy 4 lệnh', 'vi-VN')).toBe('đã chạy 4 lệnh')
    expect(continueNativeChatToolRunClause('Đã dùng 1 công cụ', 'vi')).toBe('đã dùng 1 công cụ')
  })

  it('keeps German clauses capitalized', () => {
    expect(continueNativeChatToolRunClause('Datei gelesen', 'de-DE')).toBe('Datei gelesen')
  })
})
