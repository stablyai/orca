import { describe, expect, it } from 'vitest'
import { nativeChatCommandOpensTerminal } from './native-chat-agent-profiles'

describe('nativeChatCommandOpensTerminal', () => {
  it.each([
    ['claude', '/usage'],
    ['claude', '/status'],
    ['claude', '/config'],
    ['claude', '/help'],
    ['openclaude', '/usage'],
    ['codex', '/usage'],
    ['codex', '/status']
  ] as const)('switches %s %s to Terminal because it opens a TUI dialog', (agent, command) => {
    expect(nativeChatCommandOpensTerminal(agent, command)).toBe(true)
  })

  it('leaves commands without a TUI dialog in the chat', () => {
    expect(nativeChatCommandOpensTerminal('claude', '/compact')).toBe(false)
    expect(nativeChatCommandOpensTerminal('codex', '/diff')).toBe(false)
  })
})
