import { describe, expect, it } from 'vitest'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupReplyMentions
} from './bot-group-mentions'

const bots = [
  { id: 'bot-alice', name: 'Alice' },
  { id: 'bot-bob', name: 'Bob' }
]

const group = {
  members: [
    { botId: 'bot-alice', sessionId: 's-alice' },
    { botId: 'bot-bob', sessionId: 's-bob' }
  ],
  replyMode: { kind: 'mentions' as const }
}

describe('bot-group-mentions file reference and prose masking', () => {
  it('preserves @Name mentions after backtick-wrapped @/path or @~/path references', () => {
    const text = 'Check `@/src/app.ts` and ask @Alice to run `pnpm test`'
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
    expect(botGroupDraftAudience(text, group, bots)).toEqual({
      ids: ['bot-alice'],
      addressed: true
    })

    const homeText = 'See `@~/config.json` and ask @Bob to inspect `env`'
    expect(botGroupAudience(homeText, group, bots)).toEqual(['bot-bob'])
  })

  it('preserves @Name mentions after double-quoted or smart-quoted @/path references', () => {
    const quoted = 'Look at "@/etc/hosts" and ask @Alice to check "status"'
    expect(botGroupAudience(quoted, group, bots)).toEqual(['bot-alice'])
    expect(botGroupReplyMentions(quoted, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: quoted.indexOf('@Alice') }
    ])

    const smartQuoted = 'I read \u201c@/etc/hosts\u201d and @Alice should check \u201cstatus\u201d'
    expect(botGroupReplyMentions(smartQuoted, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: smartQuoted.indexOf('@Alice') }
    ])
  })

  it('preserves @Name mentions after unquoted file paths containing quote or backtick characters', () => {
    const withQuote = '@/tmp/a"b.ts please ask @Alice to check "status"'
    expect(botGroupAudience(withQuote, group, bots)).toEqual(['bot-alice'])
    expect(botGroupReplyMentions(withQuote, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: withQuote.indexOf('@Alice') }
    ])

    const withBacktick = '@/tmp/a`b.ts please ask @Alice to run `ls`'
    expect(botGroupAudience(withBacktick, group, bots)).toEqual(['bot-alice'])
  })

  it('still masks quoted @"..." file references without leaving a bare @ or swallowing later mentions', () => {
    const text = 'Read @"my folder/file.txt" and ask @Alice to check "status"'
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
    expect(botGroupDraftAudience(text, group, bots)).toEqual({
      ids: ['bot-alice'],
      addressed: true
    })

    const leadingQuotedRef = '@"my folder/file.txt" please check'
    expect(botGroupAudience(leadingQuotedRef, group, bots)).toEqual([])
  })

  it('still masks unquoted @/path and Windows @C:\\path references', () => {
    expect(botGroupAudience('@/src/index.ts please review @Alice', group, bots)).toEqual([
      'bot-alice'
    ])
    expect(botGroupAudience('@C:\\Users\\dev\\notes.md ask @Bob', group, bots)).toEqual(['bot-bob'])
  })
})
