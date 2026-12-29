import { expect, it } from 'vitest'
import { botGroupMentionSegments } from './bot-group-mention-segments'

it('forwards non-none match classifications on mention segments and keeps plain segments text-only', () => {
  const segments = botGroupMentionSegments(
    "Ping @Maya's CoS, @maya's cos, @Everyone Helper, @Reviewer, @everyone, @EVERYONE, and @ghost.",
    ["Maya's CoS", 'Everyone Helper', 'Reviewer', 'Reviewer'],
    true
  )

  expect(segments).toEqual([
    { text: 'Ping ', mention: false },
    { text: "@Maya's CoS", mention: true, match: 'member' },
    { text: ', ', mention: false },
    { text: "@maya's cos", mention: true, match: 'member' },
    { text: ', ', mention: false },
    { text: '@Everyone Helper', mention: true, match: 'member' },
    { text: ', ', mention: false },
    { text: '@Reviewer', mention: true, match: 'ambiguous' },
    { text: ', ', mention: false },
    { text: '@everyone', mention: true, match: 'everyone' },
    { text: ', ', mention: false },
    { text: '@EVERYONE', mention: true, match: 'everyone' },
    { text: ', and @ghost.', mention: false }
  ])
})

it('leaves disabled broadcasts plain while preserving single and duplicate literal Everyone namesakes', () => {
  expect(botGroupMentionSegments('Hi @everyone and @Alice.', ['Alice'], false)).toEqual([
    { text: 'Hi @everyone and ', mention: false },
    { text: '@Alice', mention: true, match: 'member' },
    { text: '.', mention: false }
  ])

  for (const roster of [['Everyone'], ['Everyone', 'Everyone']]) {
    for (const everyone of [true, false]) {
      expect(botGroupMentionSegments('Ask @Everyone now', roster, everyone)).toEqual([
        { text: 'Ask ', mention: false },
        { text: '@Everyone', mention: true, match: 'ambiguous' },
        { text: ' now', mention: false }
      ])
    }
  }
})

it('highlights mentions followed by closing punctuation and matched emphasis', () => {
  expect(botGroupMentionSegments("**ask @Alice** and @Bob's [note]", ['Alice', 'Bob'])).toEqual([
    { text: '**ask ', mention: false },
    { text: '@Alice', mention: true, match: 'member' },
    { text: '** and ', mention: false },
    { text: '@Bob', mention: true, match: 'member' },
    { text: "'s [note]", mention: false }
  ])
})
