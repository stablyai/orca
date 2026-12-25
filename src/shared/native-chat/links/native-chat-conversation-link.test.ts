import { describe, expect, it } from 'vitest'
import {
  isNativeChatConversationScheme,
  parseNativeChatConversationLink,
  resolveNativeChatConversationTarget
} from './native-chat-conversation-link'

const SUBAGENT_ID = 'ce00f905-874b-4e33-85e8-358bdd2f1e03'
const ROOT_ID = '3c401861-74d5-4478-9167-e6ae792e3773'

describe('parseNativeChatConversationLink', () => {
  it('parses valid conversation://<id> URIs (case-insensitive scheme and optional trailing slash)', () => {
    expect(parseNativeChatConversationLink(`conversation://${SUBAGENT_ID}`)).toBe(SUBAGENT_ID)
    expect(parseNativeChatConversationLink(`  CONVERSATION://${SUBAGENT_ID}/  `)).toBe(SUBAGENT_ID)
  })

  it('rejects other schemes, query/hash/path segments, and unsafe conversation IDs', () => {
    expect(parseNativeChatConversationLink(undefined)).toBeNull()
    expect(parseNativeChatConversationLink('')).toBeNull()
    expect(parseNativeChatConversationLink(`https://example.com/${SUBAGENT_ID}`)).toBeNull()
    expect(parseNativeChatConversationLink('conversation://')).toBeNull()
    expect(parseNativeChatConversationLink(`conversation://${SUBAGENT_ID}/extra`)).toBeNull()
    expect(parseNativeChatConversationLink(`conversation://${SUBAGENT_ID}?tab=1`)).toBeNull()
    expect(parseNativeChatConversationLink(`conversation://${SUBAGENT_ID}#step-1`)).toBeNull()
    expect(parseNativeChatConversationLink('conversation://../etc/passwd')).toBeNull()
    expect(parseNativeChatConversationLink('conversation://-leading-dash')).toBeNull()
  })

  it('detects the conversation:// scheme even when the ID is malformed', () => {
    expect(isNativeChatConversationScheme(`conversation://${SUBAGENT_ID}`)).toBe(true)
    expect(isNativeChatConversationScheme('  CONVERSATION://-leading-dash  ')).toBe(true)
    expect(isNativeChatConversationScheme('https://example.com')).toBe(false)
    expect(isNativeChatConversationScheme(undefined)).toBe(false)
  })
})

describe('resolveNativeChatConversationTarget', () => {
  const roster = new Map<string, unknown>([[SUBAGENT_ID, {}]])

  it('matches known subagents exactly or case-insensitively', () => {
    expect(resolveNativeChatConversationTarget(SUBAGENT_ID, roster, ROOT_ID, false)).toEqual({
      kind: 'subagent',
      agentId: SUBAGENT_ID
    })
    expect(
      resolveNativeChatConversationTarget(SUBAGENT_ID.toUpperCase(), roster, ROOT_ID, false)
    ).toEqual({
      kind: 'subagent',
      agentId: SUBAGENT_ID
    })
  })

  it('resolves the root conversation only when inside a subagent sheet', () => {
    expect(resolveNativeChatConversationTarget(ROOT_ID, roster, ROOT_ID, false)).toBeNull()
    expect(resolveNativeChatConversationTarget(ROOT_ID, roster, ROOT_ID, true)).toEqual({
      kind: 'root'
    })
  })

  it('returns null for unknown conversation IDs', () => {
    expect(
      resolveNativeChatConversationTarget(
        '00000000-0000-0000-0000-000000000000',
        roster,
        ROOT_ID,
        true
      )
    ).toBeNull()
    expect(resolveNativeChatConversationTarget(SUBAGENT_ID, undefined, null, false)).toBeNull()
  })
})
