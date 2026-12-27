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
  it('parses optional workersTimedOut on BotItemsListReadSchema and omits when absent', () => {
    const base = {
      items: [makeTestBotItem(1)],
      counts: { working: 1 },
      seenEventId: 'e10'
    }
    const normal = BotItemsListReadSchema.parse(base)
    expect('workersTimedOut' in normal).toBe(false)

    const timedOut = BotItemsListReadSchema.parse({ ...base, workersTimedOut: true })
    expect(timedOut.workersTimedOut).toBe(true)
  })

  it('preserves prior known dispatch link fields when a refresh returns workersTimedOut: true', async () => {
    const knownLink = dispatchLink()
    const previous: BotItemsListRead = {
      items: [makeTestBotItem(1, { links: [knownLink] })],
      counts: { working: 1 },
      seenEventId: 'e10'
    }

    // 1. Snapshot timed out -> host sent state: 'unknown', pr: null.
    const unknownReply: BotItemsListRead = {
      items: [
        makeTestBotItem(1, {
          title: 'Updated title',
          links: [
            dispatchLink({
              latest: null,
              title: null,
              state: 'unknown',
              startedAt: null,
              settledAt: null,
              report: null,
              pr: null
            })
          ]
        })
      ],
      counts: { working: 1 },
      seenEventId: 'e11',
      workersTimedOut: true
    }
    const afterUnknown = await loadBotItemsList(async () => unknownReply, previous, {
      whole: true,
      parts: [],
      more: false
    })
    expect('workersTimedOut' in afterUnknown).toBe(false)
    expect(afterUnknown.items[0]?.title).toBe('Updated title')
    expect(afterUnknown.items[0]?.links[0]).toEqual(knownLink)

    // 2. Only PR probe timed out -> host sent fresh worker state + subject with pr: null.
    const partialPrReply: BotItemsListRead = {
      items: [
        makeTestBotItem(1, {
          links: [
            dispatchLink({
              title: 'Fresh worker title',
              report: { subject: 'Fresh subject', body: null },
              pr: null
            })
          ]
        })
      ],
      counts: { working: 1 },
      seenEventId: 'e12',
      workersTimedOut: true
    }
    const afterPartialPr = await loadBotItemsList(async () => partialPrReply, previous, {
      whole: true,
      parts: [],
      more: false
    })
    expect('workersTimedOut' in afterPartialPr).toBe(false)
    expect(afterPartialPr.items[0]?.links[0]).toEqual(
      dispatchLink({
        title: 'Fresh worker title',
        report: { subject: 'Fresh subject', body: null },
        pr: OPEN_PR
      })
    )

    // 3. Healthy reply (no workersTimedOut) with pr: null replaces prior PR normally.
    const healthyNoPr: BotItemsListRead = {
      items: [makeTestBotItem(1, { links: [dispatchLink({ pr: null })] })],
      counts: { working: 1 },
      seenEventId: 'e13'
    }
    const afterHealthy = await loadBotItemsList(async () => healthyNoPr, previous, {
      whole: true,
      parts: [],
      more: false
    })
    expect(afterHealthy.items[0]?.links[0]).toEqual(dispatchLink({ pr: null }))
  })
})
