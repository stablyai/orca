import { describe, expect, it } from 'vitest'
import { nativeChatTidyCommand } from './native-chat-tidy-command'

describe('nativeChatTidyCommand', () => {
  it.each([
    ['SHA=`git rev-parse --short HEAD` pnpm build', 'pnpm build'],
    ['export SHA=`git rev-parse HEAD` && pnpm build', 'pnpm build'],
    ["OUT=\"`printf '%s' '$('`\" pnpm test", 'pnpm test'],
    // Nothing runs after the assignment, so the whole line stays.
    ['SHA=`git rev-parse HEAD`', 'SHA=`git rev-parse HEAD`']
  ])('reads a backtick substitution as part of the assigned value: %s', (command, shown) => {
    expect(nativeChatTidyCommand(command)).toBe(shown)
  })

  it.each([
    ['OUT="$(rg "foo bar" src)" pnpm test', 'pnpm test'],
    // Nothing runs after the assignment, so the whole line stays.
    ['OUT="$(rg "foo bar" src)"', 'OUT="$(rg "foo bar" src)"']
  ])(
    'reads a double-quoted command substitution as part of the assigned value: %s',
    (command, shown) => {
      expect(nativeChatTidyCommand(command)).toBe(shown)
    }
  )

  it.each([
    ['NODE_ENV=production \\\n  pnpm build', 'pnpm build'],
    ['export NODE_ENV=production \\\r\n  pnpm build', 'pnpm build']
  ])('reads past an assignment continued onto the next line: %j', (command, shown) => {
    expect(nativeChatTidyCommand(command)).toBe(shown)
  })

  it('drops a literal directory after an assignment but keeps a substitution', () => {
    const command = `NODE_ENV=test && cd '/tmp/$(pwd)' && cd "$(pwd)" && pnpm test`
    expect(nativeChatTidyCommand(command)).toBe('cd "$(pwd)" && pnpm test')
  })
})
