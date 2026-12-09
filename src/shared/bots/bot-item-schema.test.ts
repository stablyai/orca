import { describe, expect, it } from 'vitest'
import { BotItemSchema } from './bot-item-schema'
import { makeTestBotItem } from './bot-item.test-fixture'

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
