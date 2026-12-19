import { describe, expect, it } from 'vitest'
import {
  continueNativeChatToolRunClause,
  NATIVE_CHAT_TOOL_RUN_SENTENCE_ENGLISH,
  nativeChatToolRunSentence
} from './native-chat-tool-run-sentence'

describe('continueNativeChatToolRunClause', () => {
  it('lowercases Vietnamese continuation clauses, including Đ', () => {
    expect(continueNativeChatToolRunClause('Đã chạy 4 lệnh', 'vi-VN')).toBe('đã chạy 4 lệnh')
    expect(continueNativeChatToolRunClause('Đã dùng 1 công cụ', 'vi')).toBe('đã dùng 1 công cụ')
  })

  it('keeps German clauses capitalized', () => {
    expect(continueNativeChatToolRunClause('Datei gelesen', 'de-DE')).toBe('Datei gelesen')
  })
})

describe('nativeChatToolRunSentence', () => {
  const settledSentence = (name: string, input: unknown): string | null =>
    nativeChatToolRunSentence(
      [{ type: 'tool-call', name, input, state: 'completed' }],
      { live: false },
      NATIVE_CHAT_TOOL_RUN_SENTENCE_ENGLISH
    )

  it('shows the command for a settled lone unclassified shell call', () => {
    expect(settledSentence('Bash', { command: 'pnpm test' })).toBe('pnpm test')
  })

  it('keeps the category summary for classified non-shell tools carrying a command field', () => {
    expect(
      settledSentence('str_replace', {
        command: 'create',
        path: 'src/app.ts',
        file_text: 'export const x = 1\n'
      })
    ).toBe('Edited 1 file')
    expect(settledSentence('mcp__docker__container', { command: 'ps' })).toBe('Used 1 integration')
  })

  it('keeps the category summary for a settled lone browser or classified read shell call', () => {
    expect(settledSentence('Bash', { command: 'orca snapshot --page p1' })).toBe('Used the browser')
    expect(settledSentence('Read', { path: 'src/app.ts', command: 'cat src/app.ts' })).toBe(
      'Read 1 file'
    )
  })
})
