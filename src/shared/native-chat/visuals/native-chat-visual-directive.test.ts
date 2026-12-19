import { describe, expect, it } from 'vitest'
import { codexOutputFilePath, isNativeChatVisualFileName } from './native-chat-visual-directive'

describe('native chat visual file names', () => {
  it('accepts Unicode letters and marks but not full-width separators or format chars', () => {
    expect(isNativeChatVisualFileName('行程地图.html')).toBe(true)
    expect(isNativeChatVisualFileName('नक्शा.html')).toBe(true)
    expect(isNativeChatVisualFileName('行程\uff0f地图.html')).toBe(false)
    expect(isNativeChatVisualFileName('行程\u202e地图.html')).toBe(false)
  })
})

it('preserves a literal host path only for an unambiguous Codex output', () => {
  expect(
    codexOutputFilePath(
      ':codex-file-citation{path="C:\\Reports\\Q1 [draft] #2.xlsx" artifact_kind="workbook" purpose="output"}'
    )
  ).toBe('C:\\Reports\\Q1 [draft] #2.xlsx')
  expect(
    codexOutputFilePath(':codex-file-citation{path="/tmp/a" path="/tmp/b" purpose="output"}')
  ).toBeNull()
  expect(
    codexOutputFilePath(':codex-file-citation{path="//server/share" purpose="output"}')
  ).toBeNull()
})
