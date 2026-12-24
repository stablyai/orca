import { expect, it } from 'vitest'
import { botGroupPostReach } from './bot-group-post-reach'
import { botGroupCompactCommand } from './bot-group-compact-command'
import { botGroupDraftAudience, roomMentions } from './bot-group-mentions'

const bots = [
  { id: 'scout', name: 'Scout' },
  { id: 'sage', name: 'Sage Bot' }
]
const group = {
  members: bots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` })),
  remoteMembers: [],
  replyMode: { kind: 'bot' as const, botId: 'scout' }
}
const compact = (text: string) => botGroupCompactCommand(text, roomMentions(text, group, bots))

it.each([
  ['/compact', {}],
  ['/Compact ', {}],
  ['@Scout /compact', {}],
  ['@Scout, @Sage Bot: /compact', {}],
  ['@everyone /compact', {}],
  ['@Scout\uFF0C/compact', {}],
  ['@Scout\n@Sage Bot /compact', {}],
  ['@Scout\n    \n/compact', {}],
  ['/compact @Scout', { instructions: '@Scout' }],
  [
    '@Scout /compact keep the dates\nand the names',
    {
      instructions: 'keep the dates\nand the names'
    }
  ],
  ['/compact keep what @Scout said', { instructions: 'keep what @Scout said' }],
  ['/compact /compact', { instructions: '/compact' }]
])('%j is a compact', (text, rest) => {
  expect(compact(text)?.command).toEqual({ name: 'compact', ...rest })
})

it.each([
  '    /compact',
  'Please run /compact when you can',
  '@Scout what does /compact do?',
  '`/compact`',
  '@Scout `/compact`',
  '```\n/compact\n```',
  '@Scout\n\n    /compact',
  '@Scout\n\n\t/compact',
  '@Scout\n\n   \t/compact',
  '@Scout\n\n    , /compact',
  '@Scout\n\n    @Sage Bot /compact',
  '"example" @Scout /compact',
  '`example` @Scout /compact',
  '> /compact',
  '/compact/notes.md',
  '/compacted',
  '/clear /compact',
  '@Nobody /compact',
  '? /compact or /clear @Sage Bot'
])('%j stays words', (text) => {
  expect(compact(text)).toBeNull()
})

it.each([
  ['/compact keep what @Sage Bot said', ['scout']],
  ['@Sage Bot /compact keep what @Scout said', ['sage']],
  ['@everyone /compact keep what @Scout said', ['scout', 'sage']],
  ['Please /compact what @Sage Bot said', ['sage']],
  ['/compact what @Sage Bot said [Image](orca-image:map)', ['sage']]
])('%j is read by the bots its label names', (text, ids) => {
  expect(botGroupDraftAudience(text, group, bots)).toMatchObject({ ids })
})

it('keeps carriage-return compaction instructions out of legacy recipients', () => {
  const room = { ...group, legacyMentions: true }
  const text = '@Scout\r    /compact keep @Sage Bot'
  expect(botGroupDraftAudience(text, room, bots)).toMatchObject({ ids: ['scout'] })
  expect(botGroupPostReach(text, 0, room, bots).audience).toEqual(['scout'])
})
