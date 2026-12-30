import { describe, expect, it } from 'vitest'
import {
  buildNativeChatPasteBytes,
  buildNativeChatPasteBytesForAgent
} from './native-chat-paste-bytes'

const BEGIN = '\x1b[200~'
const END = '\x1b[201~'

describe('buildNativeChatPasteBytes', () => {
  it('frames a short Codex chat body so its following Enter is not absorbed as text', () => {
    expect(buildNativeChatPasteBytesForAgent('List the files', 'codex')).toBe(
      `${BEGIN}List the files${END}`
    )
    expect(buildNativeChatPasteBytesForAgent('List the files', 'claude')).toBe('List the files')
  })

  it('sends no empty paste before the Enter of an image-only Codex message', () => {
    expect(buildNativeChatPasteBytesForAgent('', 'codex')).toBe('')
  })

  it('frames a single row so Claude Code does not consume column separators as Tab keys', () => {
    expect(buildNativeChatPasteBytes('milk\t2\t$4.95')).toBe(`${BEGIN}milk\t2\t$4.95${END}`)
  })

  it('multi-line text is bracketed-paste wrapped with NO trailing submit', () => {
    const text = 'line one\r\nline two\nline three'
    expect(buildNativeChatPasteBytes(text)).toBe(`${BEGIN}line one\rline two\rline three${END}`)
  })

  it('sanitizes an embedded bracketed-paste end and bare ESC before framing', () => {
    const malicious = 'before\nmid\x1b[201~ rm -rf /\x1b tail'
    const bytes = buildNativeChatPasteBytes(malicious)
    expect(bytes.startsWith(BEGIN)).toBe(true)
    expect(bytes.endsWith(END)).toBe(true)
    const inner = bytes.slice(BEGIN.length, bytes.length - END.length)
    expect(inner).not.toContain('\x1b')
    expect(inner).toContain('␛[201~')
  })

  it('frames single-line text over 512 UTF-8 bytes so agents keep every read (#13332, #32071)', () => {
    const atBoundary = 'é'.repeat(256)
    const overBoundary = `${atBoundary}x`
    expect(buildNativeChatPasteBytes(atBoundary)).toBe(atBoundary)
    expect(buildNativeChatPasteBytes(overBoundary)).toBe(`${BEGIN}${overBoundary}${END}`)
    // Each ESC becomes a 3-byte ␛, so the sent length, not the typed one, decides.
    expect(buildNativeChatPasteBytes('\x1b'.repeat(200))).toBe(`${BEGIN}${'␛'.repeat(200)}${END}`)
  })
})
