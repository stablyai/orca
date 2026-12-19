import { describe, expect, it } from 'vitest'
import { nativeChatLooksLikeCommand, nativeChatTidyCommand } from './native-chat-tidy-command'

describe('nativeChatTidyCommand', () => {
  it('cuts a command to what it runs', () => {
    expect(nativeChatTidyCommand(`TMPDIR=$(mktemp -d) trap 'rm -rf "$TMPDIR"' EXIT`)).toBe(
      `trap 'rm -rf "$TMPDIR"' EXIT`
    )
    expect(nativeChatTidyCommand('cd /repo && pnpm test --filter mobile')).toBe(
      'pnpm test --filter mobile'
    )
    expect(
      nativeChatTidyCommand('R=/a/b; end=$(( $(date +%s) + 600 )); while [ 1 ]; do sleep 30; done')
    ).toBe('while [ 1 ]; do sleep 30; done')
    expect(nativeChatTidyCommand('FOO="a b" BAR=1 node x.js')).toBe('node x.js')
    expect(nativeChatTidyCommand('\n\ngit log --oneline -5\ngit status')).toBe(
      'git log --oneline -5'
    )
  })

  it('keeps assignment-only commands and clipped remainders non-blank', () => {
    expect(nativeChatTidyCommand('FOO=bar')).toBe('FOO=bar')
    expect(nativeChatTidyCommand('FOO=bar &')).toBe('FOO=bar &')
    expect(nativeChatTidyCommand('FOO=bar # note')).toBe('FOO=bar # note')
    const clippedAtBoundary = `FOO=${'a'.repeat(74)} …`
    expect(nativeChatTidyCommand(clippedAtBoundary)).toBe(clippedAtBoundary)
  })

  it('tells a label from a command', () => {
    expect(nativeChatLooksLikeCommand('Sleep 20 seconds then print done')).toBe(false)
    expect(nativeChatLooksLikeCommand('R=/Users/a/readiness-scan')).toBe(true)
    expect(nativeChatLooksLikeCommand('sleep 20 && echo done')).toBe(true)
  })
})
