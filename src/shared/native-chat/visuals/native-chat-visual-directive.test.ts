import { describe, expect, it } from 'vitest'
import { isNativeChatVisualFileName } from './native-chat-visual-directive'

describe('native chat visual file names', () => {
  it('accepts Unicode letters and marks but not full-width separators or format chars', () => {
    expect(isNativeChatVisualFileName('行程地图.html')).toBe(true)
    expect(isNativeChatVisualFileName('नक्शा.html')).toBe(true)
    expect(isNativeChatVisualFileName('行程\uff0f地图.html')).toBe(false)
    expect(isNativeChatVisualFileName('行程\u202e地图.html')).toBe(false)
  })
})
