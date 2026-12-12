import { describe, expect, it } from 'vitest'
import {
  collectNativeChatVisualFiles,
  isNativeChatVisualFileName,
  withoutNativeChatVisualDirectiveLines
} from './native-chat-visual-directive'

describe('native chat visual file names', () => {
  it('accepts Unicode letters and marks but not full-width separators or format chars', () => {
    expect(isNativeChatVisualFileName('行程地图.html')).toBe(true)
    expect(isNativeChatVisualFileName('नक्शा.html')).toBe(true)
    expect(isNativeChatVisualFileName('行程\uff0f地图.html')).toBe(false)
    expect(isNativeChatVisualFileName('行程\u202e地图.html')).toBe(false)
  })
})

it('keeps directive examples in list fences but collects only real visual references', () => {
  const code = '- ```text\r\n  ::orca-visual{file="sample.html"}\r\n  ```'
  const text = `${code}\r\n::orca-visual{file="actual.html"}`
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['actual.html'])
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe(code)
})

it('keeps an over-indented closing fence and its visual example as text', () => {
  const code = '   ```text\r\n    ```\r\n::orca-visual{file="sample.html"}\r\n   ```'
  const text = `${code}\r\n::orca-visual{file="actual.html"}`
  const files = new Set<string>()
  collectNativeChatVisualFiles(text, files)
  expect([...files]).toEqual(['actual.html'])
  expect(withoutNativeChatVisualDirectiveLines(text)).toBe(code)
})
