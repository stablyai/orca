import { expect, it } from 'vitest'
import { botGroupCompactCommand } from './bot-group-compact-command'

const bots = [
  { id: 'scout', name: 'Scout' },
  { id: 'sage', name: 'Sage Bot' }
]
const group = {
  members: bots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` })),
  remoteMembers: []
}

it.each([
  ['/compact', {}],
  ['/Compact ', {}],
  ['@Scout /compact', {}],
  ['@Scout, @Sage Bot: /compact', {}],
  ['@everyone /compact', {}],
  ['@Scout\uFF0C/compact', {}],
  ['@Scout\n@Sage Bot /compact', {}],
  ['@Scout\n    \n/compact', {}],
  ['/compact @Scout', {}],
  [
    '@Scout /compact keep the dates\nand the names',
    {
      instructions: 'keep the dates\nand the names'
    }
  ],
  ['/compact keep what @Scout said', { instructions: 'keep what @Scout said' }],
  ['/compact /compact', { instructions: '/compact' }]
])('%j is a compact', (text, rest) => {
  expect(botGroupCompactCommand(text, group, bots)).toEqual({ name: 'compact', ...rest })
})

it.each([
  'Please run /compact when you can',
  '@Scout what does /compact do?',
  '`/compact`',
  '@Scout `/compact`',
  '```\n/compact\n```',
  '@Scout\n\n    /compact',
  '@Scout\n\n\t/compact',
  '@Scout\n\n   \t/compact',
  '> /compact',
  '/compact/notes.md',
  '/compacted',
  '/clear /compact',
  '@Nobody /compact'
])('%j stays words', (text) => {
  expect(botGroupCompactCommand(text, group, bots)).toBeNull()
})
