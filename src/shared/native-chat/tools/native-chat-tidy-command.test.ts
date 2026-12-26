import { describe, expect, it } from 'vitest'
import { nativeChatTidyCommand } from './native-chat-tidy-command'

describe('nativeChatTidyCommand', () => {
  it.each([
    ['SHA=`git rev-parse --short HEAD` pnpm build', 'pnpm build'],
    ['export SHA=`git rev-parse HEAD` && pnpm build', 'pnpm build'],
    // Nothing runs after the assignment, so the whole line stays.
    ['SHA=`git rev-parse HEAD`', 'SHA=`git rev-parse HEAD`']
  ])('reads a backtick substitution as part of the assigned value: %s', (command, shown) => {
    expect(nativeChatTidyCommand(command)).toBe(shown)
  })

  it.each([
    ['NODE_ENV=production \\\n  pnpm build', 'pnpm build'],
    ['export NODE_ENV=production \\\r\n  pnpm build', 'pnpm build']
  ])('reads past an assignment continued onto the next line: %j', (command, shown) => {
    expect(nativeChatTidyCommand(command)).toBe(shown)
  })

  it.each([
    [
      'cd "$(git rev-parse --show-toplevel)" && pnpm test',
      'cd "$(git rev-parse --show-toplevel)" && pnpm test'
    ],
    ['cd $(pwd) && pnpm test', 'cd $(pwd) && pnpm test'],
    ['cd `pwd` && pnpm test', 'cd `pwd` && pnpm test'],
    ['cd (Get-Location) && pnpm test', 'cd (Get-Location) && pnpm test'],
    [
      'NODE_ENV=test && cd "$(git rev-parse --show-toplevel)" && pnpm test',
      'cd "$(git rev-parse --show-toplevel)" && pnpm test'
    ]
  ])('keeps a leading cd whose target runs executable syntax: %s', (command, shown) => {
    expect(nativeChatTidyCommand(command)).toBe(shown)
  })
})
