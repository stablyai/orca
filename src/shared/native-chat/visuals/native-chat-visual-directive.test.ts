import { describe, expect, it } from 'vitest'
import {
  isNativeChatVisualFileName,
  withoutPendingNativeChatVisualDirectiveTail
} from './native-chat-visual-directive'

describe('native chat visual file names', () => {
  it('accepts Unicode letters and marks but not full-width separators or format chars', () => {
    expect(isNativeChatVisualFileName('行程地图.html')).toBe(true)
    expect(isNativeChatVisualFileName('नक्शा.html')).toBe(true)
    expect(isNativeChatVisualFileName('行程\uff0f地图.html')).toBe(false)
    expect(isNativeChatVisualFileName('行程\u202e地图.html')).toBe(false)
  })
})

it.each([
  ['hello\r::orca-visual{file="a', 'hello\r'],
  ['hello\r::orca-webhook{hook="wh_', 'hello\r'],
  ['hello\r\n::orca-visual{file="a', 'hello\r\n'],
  ['::orca-visual{file="a.html"}\r', '::orca-visual{file="a.html"}\r']
])('holds only the pending directive after the last line ending in %j', (text, expected) => {
  expect(withoutPendingNativeChatVisualDirectiveTail(text)).toBe(expected)
})
