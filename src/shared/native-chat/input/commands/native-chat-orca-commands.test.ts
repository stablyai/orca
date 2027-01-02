import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_NEW_CHAT_COMMAND,
  parseNativeChatNewChatDraft,
  withNativeChatOrcaCommands
} from './native-chat-orca-commands'

describe('parseNativeChatNewChatDraft', () => {
  it('matches bare /new-chat with optional surrounding whitespace and case insensitivity', () => {
    expect(parseNativeChatNewChatDraft('/new-chat')).toEqual({
      matched: true,
      hasTrailingText: false
    })
    expect(parseNativeChatNewChatDraft('  /NEW-CHAT   ')).toEqual({
      matched: true,
      hasTrailingText: false
    })
  })

  it('flags trailing text so the composer does not drop unsent messages', () => {
    expect(parseNativeChatNewChatDraft('/new-chat start fresh')).toEqual({
      matched: true,
      hasTrailingText: true
    })
    expect(parseNativeChatNewChatDraft('/new-chat\nfollow-up')).toEqual({
      matched: true,
      hasTrailingText: true
    })
  })

  it('rejects non-matching commands and ordinary prompts', () => {
    expect(parseNativeChatNewChatDraft('/new')).toBeNull()
    expect(parseNativeChatNewChatDraft('/new-chat2')).toBeNull()
    expect(parseNativeChatNewChatDraft('please run /new-chat')).toBeNull()
    expect(parseNativeChatNewChatDraft('')).toBeNull()
  })
})

describe('withNativeChatOrcaCommands /new-chat', () => {
  it('adds /new-chat as an Orca-owned command only when enabled and replaces same-named agent rows', () => {
    const base = [
      { name: 'clear', description: 'Clear conversation context' },
      { name: NATIVE_CHAT_NEW_CHAT_COMMAND, description: 'Agent new-chat' }
    ]

    const withoutNewChat = withNativeChatOrcaCommands(base, { resume: 'History' })
    expect(withoutNewChat.find((c) => c.name === NATIVE_CHAT_NEW_CHAT_COMMAND)).toEqual({
      name: NATIVE_CHAT_NEW_CHAT_COMMAND,
      description: 'Agent new-chat'
    })

    const withNewChat = withNativeChatOrcaCommands(base, {
      resume: 'History',
      newChat: 'Start a new Home Chat and archive the current one'
    })
    const rows = withNewChat.filter((c) => c.name === NATIVE_CHAT_NEW_CHAT_COMMAND)
    expect(rows).toEqual([
      {
        name: NATIVE_CHAT_NEW_CHAT_COMMAND,
        description: 'Start a new Home Chat and archive the current one',
        orcaOwned: true
      }
    ])
  })
})
