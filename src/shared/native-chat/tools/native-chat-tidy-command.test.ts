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
})
