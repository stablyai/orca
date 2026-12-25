import { describe, expect, it } from 'vitest'
import { BotItemSchema } from './bot-item-schema'
import { botItemQuestionView } from './items/bot-item-question-view'
import { makeTestBotItem } from './items/bot-item.test-fixture'

function dispatchLink(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'dispatch',
    ref: 'ctx_1',
    latest: null,
    title: 'Investigate',
    state: 'working',
    host: null,
    startedAt: 1000,
    settledAt: null,
    report: null,
    pr: null,
    ...extra
  }
}

describe('BotItemSchema dispatch link agent', () => {
  it('parses absent, string, unknown, null, and salvages invalid non-string agent values', () => {
    const raw = {
      ...makeTestBotItem(1),
      links: [
        dispatchLink(),
        dispatchLink({ ref: 'ctx_2', agent: 'claude' }),
        dispatchLink({ ref: 'ctx_3', agent: 'future-agent' }),
        dispatchLink({ ref: 'ctx_4', agent: null }),
        dispatchLink({ ref: 'ctx_5', agent: 7 })
      ]
    }
    const parsed = BotItemSchema.parse(raw)
    expect(parsed.links).toHaveLength(5)
    expect(parsed.links.map((link) => (link.kind === 'dispatch' ? link.agent : null))).toEqual([
      undefined,
      'claude',
      'future-agent',
      undefined,
      undefined
    ])
  })
})

describe('BotItemSchema question images', () => {
  it('keeps valid question.images, allows absent images from older hosts, and salvages malformed entries', () => {
    const validImage = { path: '/att/chart.png', name: 'chart.png', bytes: 4200 }
    const withImages = BotItemSchema.parse({
      ...makeTestBotItem(2),
      question: {
        eventId: 'e10',
        text: 'Ship?',
        images: [validImage, { path: 123, name: null }]
      }
    })
    expect(withImages.question?.images).toEqual([validImage])

    const legacy = BotItemSchema.parse({
      ...makeTestBotItem(3),
      question: { eventId: 'e11', text: 'Ship?' }
    })
    expect(legacy.question?.images).toBeUndefined()

    const malformed = BotItemSchema.parse({
      ...makeTestBotItem(4),
      question: { eventId: 'e12', text: 'Ship?', images: 'not-an-array' }
    })
    expect(malformed.question?.images).toBeUndefined()

    expect(
      botItemQuestionView('e13', { text: 'Check chart', images: [validImage, { path: 99 }] }).images
    ).toEqual([validImage])
    expect(botItemQuestionView('e14', { text: 'No images' }).images).toBeUndefined()
  })
})
