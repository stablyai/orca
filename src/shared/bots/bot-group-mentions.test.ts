import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from '../native-chat/input/composer/agent-image-paste'
import {
  botGroupAudience,
  botGroupReplyDraft,
  botGroupReplyDraftWithPrefix,
  botGroupReplyMentions,
  stripUneditedBotGroupReplyPrefix
} from './bot-group-mentions'
import type { BotGroup } from './bot-group-schema'

const bots = [
  { id: 'bot-alice', name: 'Alice' },
  { id: 'bot-bob', name: 'Bob' }
]
const group: Pick<BotGroup, 'members' | 'replyMode'> = {
  members: [
    { botId: 'bot-alice', sessionId: 'session-alice' },
    { botId: 'bot-bob', sessionId: 'session-bob' }
  ],
  replyMode: { kind: 'bot', botId: 'bot-bob' }
}

describe('file references beside quoted prose', () => {
  it.each([
    ['Check `@/src/app.ts` and ask @Alice to run `pnpm test`'],
    ['Look at "@/etc/hosts" and ask @Alice to check "status"'],
    ['Look at “@~/notes.md” and ask @Alice to check “status”'],
    ['Open @/a.ts` and ask @Alice to run `pnpm test`']
  ])('still addresses the member named between them: %s', (text) => {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
  })

  it.each(['/a/@Alice', '/a b/@Alice', '/a "b"/@Alice', `/a "b" 'c'/@Alice`, 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s from addressing anyone',
    (path) => {
      const text = `${formatNativeChatFileReference(path)} \`x\` "y"`
      expect(botGroupAudience(text, group, bots)).toEqual(['bot-bob'])
    }
  )

  it.each(['/a/@Alice/x.png', '/a "b"/@Alice', 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s masked after a stray quote',
    (path) => {
      const text = `the 5" screen ${formatNativeChatFileReference(path)} more`
      expect(botGroupAudience(text, group, bots)).toEqual(['bot-bob'])
      expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual([])
    }
  )

  it.each([
    'The 27" monitor flickers. @Alice can you check',
    'Use 2" margins. @Alice compare @"/a b.pdf" and'
  ])('still addresses a member named after a stray quote and before a quoted path: %s', (lead) => {
    const text = `${lead} ${formatNativeChatFileReference('/Users/me/Desktop/Screen Shot 1.png')}`
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
    expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: text.indexOf('@Alice') }
    ])
  })

  it('hands a reply off to a member named after a quoted path', () => {
    const reply = 'Look at "@/etc/hosts" and ask @Alice to check "status"'
    expect(botGroupReplyMentions(reply, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: reply.indexOf('@Alice') }
    ])
  })
})

describe('botGroupReplyDraft', () => {
  it('prefills @Bot for plain drafts without duplicating or clobbering explicit mentions', () => {
    expect(botGroupReplyDraft('bot-bob', '', group, bots)).toBe('@Bob ')
    expect(botGroupReplyDraft('bot-bob', 'check rollback path', group, bots)).toBe(
      '@Bob check rollback path'
    )
    expect(botGroupReplyDraft('bot-bob', '@Bob check rollback path', group, bots)).toBe(
      '@Bob check rollback path'
    )
    expect(botGroupReplyDraft('bot-bob', '@Alice @Bob compare both', group, bots)).toBe(
      '@Alice @Bob compare both'
    )
    expect(botGroupReplyDraft('bot-bob', '@Alice check this', group, bots)).toBe(
      '@Alice check this'
    )
  })

  it('replaces an unedited automatic prefix when switching targets while preserving user text and mentions', () => {
    const first = botGroupReplyDraftWithPrefix('bot-alice', 'please check', group, bots)
    expect(first).toEqual({ draft: '@Alice please check', automaticPrefix: '@Alice ' })

    const switched = botGroupReplyDraftWithPrefix(
      'bot-bob',
      first.draft,
      group,
      bots,
      first.automaticPrefix
    )
    expect(switched).toEqual({ draft: '@Bob please check', automaticPrefix: '@Bob ' })

    // Appending a user-authored mention after the automatic prefix keeps it when switching targets.
    const switchedWithUserMention = botGroupReplyDraftWithPrefix(
      'bot-bob',
      '@Alice please check cc @Alice',
      group,
      bots,
      '@Alice '
    )
    expect(switchedWithUserMention).toEqual({
      draft: '@Bob please check cc @Alice',
      automaticPrefix: '@Bob '
    })

    // Once the prefix itself is edited, it is treated as user-authored and not replaced.
    const edited = botGroupReplyDraftWithPrefix(
      'bot-bob',
      '@Alice, please check',
      group,
      bots,
      '@Alice '
    )
    expect(edited).toEqual({ draft: '@Alice, please check', automaticPrefix: null })

    // Stripping unedited automatic prefix restores the user draft cleanly.
    expect(stripUneditedBotGroupReplyPrefix('@Alice please check', '@Alice ', group, bots)).toBe(
      'please check'
    )
    expect(stripUneditedBotGroupReplyPrefix('@Alice, please check', '@Alice ', group, bots)).toBe(
      null
    )
  })
})
