import { describe, expect, it } from 'vitest'
import {
  isNativeChatSideChatCommand,
  parseNativeChatSideChatDraft,
  withNativeChatSideChatCommands
} from './native-chat-side-chat-command'
import {
  isNativeChatBtwCommand,
  parseNativeChatBtwDraft,
  withNativeChatBtwCommand
} from './native-chat-btw-command'

describe('native chat /side and /btw command separation', () => {
  it('parses /side only as side-chat fork and /btw only as inline btw', () => {
    expect(parseNativeChatSideChatDraft('/side what is this?')).toEqual({
      question: 'what is this?'
    })
    expect(parseNativeChatSideChatDraft('/btw what is stuck?')).toBeNull()

    expect(parseNativeChatBtwDraft('/btw what is stuck?')).toEqual({
      question: 'what is stuck?'
    })
    expect(parseNativeChatBtwDraft('/btw')).toEqual({ question: '' })
    expect(parseNativeChatBtwDraft('/side what is this?')).toBeNull()
    expect(parseNativeChatBtwDraft('hello /btw not leading')).toBeNull()
  })

  it('classifies command names distinctly and keeps Orca rows ahead of agent commands', () => {
    expect(isNativeChatSideChatCommand('side')).toBe(true)
    expect(isNativeChatSideChatCommand('btw')).toBe(false)
    expect(isNativeChatBtwCommand('btw')).toBe(true)
    expect(isNativeChatBtwCommand('side')).toBe(false)

    const initial = [
      { name: 'side', description: 'agent side' },
      { name: 'btw', description: 'agent btw' },
      { name: 'compact', description: 'compact' }
    ]
    const withSide = withNativeChatSideChatCommands(initial, {
      side: 'Fork side chat',
      argumentHint: '<question>',
      unavailableReason: null
    })
    const withBoth = withNativeChatBtwCommand(withSide, {
      description: 'Ask inline btw',
      argumentHint: '<question>'
    })

    expect(withBoth.map((c) => [c.name, c.orcaOwned])).toEqual([
      ['compact', undefined],
      ['btw', true],
      ['side', true]
    ])
  })
})
