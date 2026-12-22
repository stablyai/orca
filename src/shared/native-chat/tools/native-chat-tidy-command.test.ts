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

  it.each([
    [String.raw`cd /Users/a/Library/Application\ Support/app && pnpm test`, 'pnpm test'],
    [String.raw`cd "a \"b\" c"; pnpm test`, 'pnpm test'],
    [String.raw`MSG="fix \"bug" git status`, 'git status'],
    [String.raw`DIR=my\ dir node x.js`, 'node x.js'],
    [String.raw`cd /tmp/a\ b\;c && pnpm test`, 'pnpm test'],
    [String.raw`cd /tmp/a\ b && cd repo;make; pwd`, 'make; pwd'],
    [String.raw`cd ~/"a&&b" && make`, 'make'],
    [String.raw`cd a"x;y"b && ls`, 'ls'],
    [String.raw`cd C:\proj\; npm test`, 'npm test'],
    [String.raw`cd C:\foo\&& x`, 'x'],
    [String.raw`cd /a\;b; ls`, 'ls'],
    [String.raw`cd /a\&\&b && ls`, 'ls'],
    [String.raw`cd C:\foo\ && pnpm test`, 'pnpm test'],
    [String.raw`cd C:\foo\ &&pnpm test;echo`, 'pnpm test;echo'],
    [String.raw`cd repo;cat My\ File; echo done`, String.raw`cat My\ File; echo done`],
    [String.raw`cd repo\\;./My\ Script; pwd`, String.raw`./My\ Script; pwd`],
    [String.raw`cd "a\\" || echo "; rm"`, String.raw`cd "a\\" || echo "; rm"`],
    [String.raw`cd "C:\foo\bar" && pnpm test`, 'pnpm test'],
    [String.raw`cd "C:\Program Files\" && pnpm test`, 'pnpm test'],
    [String.raw`FOO=C:\bar\baz node x.js`, 'node x.js'],
    [String.raw`FOO='C:\bar\' node x.js`, 'node x.js']
  ])('reads backslashes in %s', (command, expected) => {
    expect(nativeChatTidyCommand(command)).toBe(expected)
  })

  it.each([
    ['cd /repo\nOUT=/tmp/x\npnpm build\npnpm test', 'pnpm build'],
    ['cd /repo && \\\n  pnpm build \\\r\n  --filter web', 'pnpm build --filter web'],
    ['MSG="first\nsecond"\ngit commit -m "$MSG"', 'git commit -m "$MSG"'],
    ['pnpm build && cd dist && ls', 'pnpm build && cd dist && ls'],
    ['cd /repo', 'cd /repo'],
    ['cd /repo && OUT=/tmp/x', 'cd /repo && OUT=/tmp/x']
  ])('reads lines and a later cd in %j', (command, expected) => {
    expect(nativeChatTidyCommand(command)).toBe(expected)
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
