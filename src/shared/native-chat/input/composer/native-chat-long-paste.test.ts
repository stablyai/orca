import { describe, expect, it } from 'vitest'
import { isNativeChatLongPaste } from './native-chat-long-paste'

describe('isNativeChatLongPaste', () => {
  it('keeps short single-line and nine-line pastes inline', () => {
    expect(isNativeChatLongPaste('')).toBe(false)
    expect(isNativeChatLongPaste('hello world')).toBe(false)
    expect(isNativeChatLongPaste('a'.repeat(4095))).toBe(false)
    expect(isNativeChatLongPaste('中'.repeat(1365))).toBe(false)
    expect(isNativeChatLongPaste(`${'line\n'.repeat(8)}line`)).toBe(false)
    expect(isNativeChatLongPaste('line\n'.repeat(9))).toBe(false)
    expect(isNativeChatLongPaste('line\r\n'.repeat(9))).toBe(false)
    expect(isNativeChatLongPaste('line\r'.repeat(9))).toBe(false)
  })

  it('collapses ten-line pastes across LF, CRLF, and CR', () => {
    expect(isNativeChatLongPaste(`${'line\n'.repeat(9)}line`)).toBe(true)
    expect(isNativeChatLongPaste(`${'line\r\n'.repeat(9)}line`)).toBe(true)
    expect(isNativeChatLongPaste(`${'line\r'.repeat(9)}line`)).toBe(true)
    expect(isNativeChatLongPaste('line\r\n'.repeat(10))).toBe(true)
    expect(isNativeChatLongPaste(`${'line\n'.repeat(9)}\n`)).toBe(true)
  })

  it('collapses dense single-line pastes at 4 KiB UTF-8', () => {
    expect(isNativeChatLongPaste('a'.repeat(4096))).toBe(true)
    expect(isNativeChatLongPaste('中'.repeat(1366))).toBe(true)
  })

  it('honors tighter caller-provided byte limits', () => {
    expect(isNativeChatLongPaste('a'.repeat(99), 100)).toBe(false)
    expect(isNativeChatLongPaste('a'.repeat(100), 100)).toBe(true)
    expect(isNativeChatLongPaste('中'.repeat(34), 100)).toBe(true)
  })
})
