import { describe, expect, it } from 'vitest'
import {
  countNativeChatPasteLines,
  shouldCollapseNativeChatPasteToCard
} from './native-chat-pasted-text-card'

describe('native-chat-pasted-text-card', () => {
  it('counts LF, CRLF, and CR lines while ignoring a single trailing line ending', () => {
    expect(countNativeChatPasteLines('')).toBe(0)
    expect(countNativeChatPasteLines('one line')).toBe(1)
    expect(countNativeChatPasteLines('one line\n')).toBe(1)
    expect(countNativeChatPasteLines('a\r\nb\r\nc\r\n')).toBe(3)
    expect(countNativeChatPasteLines('a\rb\rc')).toBe(3)
    expect(countNativeChatPasteLines('a\nb\n\n')).toBe(3)
  })

  it('collapses pastes at 12+ lines or 2 KiB UTF-8 while keeping shorter notes inline', () => {
    const elevenLines = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n')
    const twelveLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')
    expect(shouldCollapseNativeChatPasteToCard(`${elevenLines}\n`)).toBe(false)
    expect(shouldCollapseNativeChatPasteToCard(twelveLines)).toBe(true)
    expect(shouldCollapseNativeChatPasteToCard('a'.repeat(2047))).toBe(false)
    expect(shouldCollapseNativeChatPasteToCard('a'.repeat(2048))).toBe(true)
    // 683 3-byte Hangul chars = 2,049 UTF-8 bytes >= 2 KiB
    expect(shouldCollapseNativeChatPasteToCard('가'.repeat(682))).toBe(false)
    expect(shouldCollapseNativeChatPasteToCard('가'.repeat(683))).toBe(true)
    expect(shouldCollapseNativeChatPasteToCard('\n'.repeat(20))).toBe(false)
  })
})
