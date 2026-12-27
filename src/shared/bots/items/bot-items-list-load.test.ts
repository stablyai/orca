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
  title: 'Bound list enrichment',
  checkedAt: 1_000,
  worktreeId: 'repo::/ctx_1'
}

function dispatchLink(
  overrides: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>> = {}
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref: 'ctx_1',
    latest: 'ctx_1_followup',
    title: 'Worker title',
    state: 'completed',
    agent: 'codex',
    host: null,
    startedAt: 100,
    settledAt: 200,
    report: { subject: 'Shipped', body: null },
    reason: null,
    pr: OPEN_PR,
    ...overrides
  }
}

describe('loadBotItemsList workersTimedOut no-flicker merge', () => {
  const ask = { whole: true, parts: [], more: false }
  const known = dispatchLink()
  const list = (link: typeof known): BotItemsListRead => ({
    items: [makeTestBotItem(1, { links: [link] })],
    counts: { working: 1 },
    seenEventId: 'e10'
  })
  const previous = list(known)

  it('keeps only the unresolved fields and strips timeout metadata before caching', async () => {
    const refresh = (link: typeof known, fields: Partial<BotItemsListRead>) =>
      loadBotItemsList(
        async () =>
          BotItemsListReadSchema.parse({ ...list(link), workersTimedOut: true, ...fields }),
        previous,
        ask
      )
    const unknown = dispatchLink({ state: 'unknown', latest: null, title: null, pr: null })
    expect(await refresh(unknown, { unresolvedWorkerRefs: [known.ref] })).toEqual(previous)
    const fresh = dispatchLink({ title: 'Fresh title', pr: null })
    expect(await refresh(fresh, { unresolvedPrRefs: [known.ref] })).toEqual(
      list({ ...fresh, pr: OPEN_PR })
    )
    expect(await loadBotItemsList(async () => list(fresh), previous, ask)).toEqual(list(fresh))
  })

  it.each([
    dispatchLink({ state: 'missing', pr: null }),
    dispatchLink({ latest: 'c2', pr: null }),
    dispatchLink({ state: 'unknown', title: 'Unverifiable', pr: null }),
    dispatchLink({ pr: null })
  ])('accepts resolved $state / $latest when a probe expires', async (link) => {
    const unresolvedPrRefs = [
      link.latest === 'c2' || link.state === 'missing' ? known.ref : 'other'
    ]
    const result = await loadBotItemsList(
      async () => ({ ...list(link), workersTimedOut: true, unresolvedPrRefs }),
      previous,
      ask
    )
    expect(result.items[0]?.links[0]).toEqual(link)
  })
})
