import { describe, expect, it } from 'vitest'
import { groupBotItems } from './bot-item-groups'
import { makeTestBotItem } from './bot-item.test-fixture'
import { botItemTitleSnippet, createBotItemsSearchIndex } from './bot-items-search'

const NOW = Date.parse('2026-11-14T12:00:00Z')

describe('bot-items-search', () => {
  const items = [
    makeTestBotItem(432, {
      status: 'needs_you',
      title: 'Approve retry backoff policy for Stripe billing webhook deliveries after 5xx',
      description: 'Contains secret keyword zebra only in description',
      descriptionSnippet: 'Contains secret keyword zebra only in description',
      lastActivityAt: NOW - 1000
    }),
    makeTestBotItem(420, {
      status: 'working',
      title: 'Investigate duplicate Webhook delivery retries',
      lastActivityAt: NOW - 2000
    }),
    makeTestBotItem(411, {
      status: 'planned',
      title: 'Resume failed webhook dead-letter queue',
      lastActivityAt: NOW - 3000
    }),
    makeTestBotItem(403, {
      status: 'done',
      title: 'Verify billing webhook health-check pings',
      lastActivityAt: NOW - 4000
    }),
    makeTestBotItem(402, {
      status: 'canceled',
      title: 'Deprecated OAuth token migration',
      lastActivityAt: NOW - 5000
    })
  ]

  const groups = groupBotItems(items, null, NOW, 'e0')
  const search = createBotItemsSearchIndex(groups)

  it('matches title case-insensitively across open, folded, and closed groups while ignoring descriptions', () => {
    expect(search('   ')).toBeNull()
    expect(search('zebra')?.matches.size).toBe(0)

    const result = search('WEBHOOK')
    expect(result?.matches.size).toBe(4)
    expect(result?.groups.needs_you.map((item) => item.number)).toEqual([432])
    expect(result?.groups.working.map((item) => item.number)).toEqual([420])
    expect(result?.groups.planned.map((item) => item.number)).toEqual([411])
    expect(result?.groups.closed.map((item) => item.number)).toEqual([403])
    expect(result?.groups.waiting).toEqual([])
    expect(result?.groups.snoozed).toEqual([])
    expect(result?.groups.stale).toEqual([])

    const match420 = result?.matches.get(items[1]!.uid)
    expect(match420?.titleRanges).toEqual([{ start: 22, end: 29 }])
    expect(match420?.numberRanges).toEqual([])
  })

  it('matches item numbers with or without leading # including closed items', () => {
    const withHash = search('#402')
    expect(withHash?.matches.size).toBe(1)
    expect(withHash?.groups.closed.map((item) => item.number)).toEqual([402])
    expect(withHash?.matches.get(items[4]!.uid)?.numberRanges).toEqual([{ start: 0, end: 4 }])

    const digitsOnly = search('432')
    expect(digitsOnly?.matches.size).toBe(1)
    expect(digitsOnly?.groups.needs_you.map((item) => item.number)).toEqual([432])
    expect(digitsOnly?.matches.get(items[0]!.uid)?.numberRanges).toEqual([{ start: 1, end: 4 }])
  })

  it('shortens long titles from the front so late matches stay visible and shifts ranges', () => {
    const title = 'Approve retry backoff policy for Stripe billing webhook deliveries after 5xx'
    const start = title.indexOf('webhook')
    const snippet = botItemTitleSnippet(title, [{ start, end: start + 'webhook'.length }])
    expect(snippet.text).toBe('…billing webhook deliveries after 5xx')
    expect(snippet.text.slice(snippet.ranges[0]!.start, snippet.ranges[0]!.end)).toBe('webhook')

    const shortTitle = 'Decide on webhook signature rotation'
    const shortStart = shortTitle.indexOf('webhook')
    const unshortened = botItemTitleSnippet(shortTitle, [
      { start: shortStart, end: shortStart + 'webhook'.length }
    ])
    expect(unshortened.text).toBe(shortTitle)
    expect(unshortened.ranges).toEqual([{ start: shortStart, end: shortStart + 'webhook'.length }])
  })

  it('reuses results and match objects when highlight ranges are unchanged', () => {
    const first = search('webhook')
    const equivalent = search('WEBHOOK  ')
    expect(equivalent).toBe(first)

    const narrowed = search('webhook billing')
    expect(narrowed?.matches.get(items[0]!.uid)).not.toBe(first?.matches.get(items[0]!.uid))

    const sameMatchLater = createBotItemsSearchIndex(groups)
    const rev = sameMatchLater('432')
    const revAndWord = sameMatchLater('432 ')
    expect(revAndWord?.matches.get(items[0]!.uid)).toBe(rev?.matches.get(items[0]!.uid))
  })
})
