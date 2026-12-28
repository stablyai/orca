import { describe, expect, it } from 'vitest'
import { BotItemsListReadSchema, type BotItemsListRead } from './bot-item-schema'
import { loadBotItemsList } from './bot-items-list-load'
import { makeTestBotItem } from './bot-item.test-fixture'
import type { BotItemLinkView, BotItemPullRequest } from './bot-items'

const OPEN_PR: BotItemPullRequest = {
  shown: true,
  ref: 'stablyai/orca#42',
  number: 42,
  url: 'https://github.com/stablyai/orca/pull/42',
  state: 'open',
  checks: 'success',
  review: 'approved',
  checkedAt: 1_000
}

const known: Extract<BotItemLinkView, { kind: 'dispatch' }> = {
  kind: 'dispatch',
  ref: 'ctx_1',
  latest: 'ctx_1_followup',
  title: 'Worker title',
  state: 'completed',
  host: null,
  startedAt: 100,
  settledAt: 200,
  report: { subject: 'Shipped', body: null },
  pr: OPEN_PR
}

describe('loadBotItemsList workersTimedOut no-flicker merge', () => {
  const ask = { whole: true, parts: [], more: false }
  const list = (link: typeof known): BotItemsListRead => ({
    items: [makeTestBotItem(1, { links: [link] })],
    counts: { working: 1 },
    seenEventId: 'e10'
  })
  const previous = list(known)
  const refresh = (link: typeof known, fields: Partial<BotItemsListRead>) => {
    const page = BotItemsListReadSchema.parse({ ...list(link), workersTimedOut: true, ...fields })
    return loadBotItemsList(async () => page, previous, ask)
  }

  it('keeps only the unresolved fields and strips timeout metadata before caching', async () => {
    const unknown = { ...known, state: 'unknown', latest: null, title: null, pr: null } as const
    expect(await refresh(unknown, { unresolvedWorkerRefs: [known.ref] })).toEqual(previous)
    const fresh = { ...known, title: 'Fresh title', pr: null } as const
    expect(await refresh(fresh, { unresolvedPrRefs: [known.ref] })).toEqual(
      list({ ...fresh, pr: OPEN_PR })
    )
    expect(await loadBotItemsList(async () => list(fresh), previous, ask)).toEqual(list(fresh))
  })

  it('keeps a shared dispatch’s cleared PR when the next page times out', async () => {
    const cleared = { ...known, pr: null }
    const first = { ...list(cleared), nextClosedCursor: '2:1' }
    const items = [makeTestBotItem(2, { status: 'done', links: [cleared] })]
    const next = {
      ...previous,
      items,
      workersTimedOut: true as const,
      unresolvedPrRefs: [known.ref]
    }
    const read = await loadBotItemsList(async (p) => (p.closedCursor ? next : first), previous, ask)
    expect(read.items.map((item) => item.links)).toEqual([[cleared], [cleared]])
  })

  it.each([
    { ...known, state: 'missing', pr: null },
    { ...known, latest: 'c2', pr: null },
    { ...known, state: 'unknown', title: 'Unverifiable', pr: null },
    { ...known, pr: null }
  ] as const)('accepts resolved $state / $latest when a probe expires', async (link) => {
    const target = link.latest === 'c2' || link.state === 'missing' ? known.ref : 'other'
    expect(await refresh(link, { unresolvedPrRefs: [target] })).toEqual(list(link))
  })
})
