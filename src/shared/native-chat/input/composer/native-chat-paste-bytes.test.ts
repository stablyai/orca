import { describe, expect, it } from 'vitest'
import {
  buildNativeChatPasteBytes,
  buildNativeChatPasteBytesForAgent
} from './native-chat-paste-bytes'

const BEGIN = '\x1b[200~'
const END = '\x1b[201~'

describe('buildNativeChatPasteBytes', () => {
  const composerScreen = ['› Ask Codex to do anything', '  ? for shortcuts   100% context left']

  it('frames a short Codex chat body so its following Enter is not absorbed as text', () => {
    expect(buildNativeChatPasteBytesForAgent('List the files', 'codex', composerScreen)).toBe(
      `${BEGIN}List the files${END}`
    )
    expect(buildNativeChatPasteBytesForAgent('List the files', 'claude', composerScreen)).toBe(
      'List the files'
    )
    expect(buildNativeChatPasteBytesForAgent('', 'codex', composerScreen)).toBe('')
  })

  it.each([
    ['no rendered screen', []],
    ['a plan menu', ['› 1. Yes, implement this plan', '  3. No', '  enter select · esc back']],
    [
      'an approval a narrow screen wraps',
      [
        '› 1. Yes, proceed (y)',
        '  2. No, and tell Codex what to do',
        '     differently (esc)',
        '  Press enter to confirm or esc to',
        '  cancel'
      ]
    ],
    ['a choice the host blanked as a draft', ['›', '  2. Yes, clear context', '  3. No']],
    [
      'a list without numbers',
      ['› Alpha', '  Beta', '  Press enter to confirm or esc to', '  go back']
    ],
    ['a side pane beside the composer', ['› Ask Codex │ 1. Yes', '  ? for shortcuts │ esc close']]
  ])('types a refusal unframed into Codex with %s, so Enter cannot approve', (_name, rows) => {
    expect(buildNativeChatPasteBytesForAgent('3', 'codex', rows)).toBe('3')
    expect(buildNativeChatPasteBytesForAgent('no, do not run that', 'codex', rows)).toBe(
      'no, do not run that'
    )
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
