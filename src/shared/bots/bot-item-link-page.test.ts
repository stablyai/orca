import { isBotItemSessionWord } from './bot-item-session-ref'
import { botItemLinkNames } from './bot-item-link-names'
import { describe, expect, it } from 'vitest'
import type { BotItemLinkView } from './bot-items'
import { BOT_ITEM_LINK_ROWS, botItemLinkPage, botItemLinkRows } from './bot-item-link-rows'
import { botItemLinkPreview, botItemLinksByImportance } from './bot-item-link-order'
import { botItemLinkSearch, botItemLinkSearchIndex } from './bot-item-link-search'

const worker = (
  i: number,
  pr: number | null = null
): Extract<BotItemLinkView, { kind: 'dispatch' }> => ({
  kind: 'dispatch',
  ref: `ctx_${i}`,
  latest: null,
  title: `Worker ${i}`,
  state: 'completed',
  host: null,
  startedAt: i,
  settledAt: null,
  report: null,
  pr:
    pr === null
      ? null
      : {
          shown: true,
          ref: `acme/app#${pr}`,
          number: pr,
          url: `https://github.com/acme/app/pull/${pr}`,
          state: 'open',
          checks: 'success',
          review: null,
          title: `Change ${pr}`,
          checkedAt: 0
        }
})

/** Every row the desktop list draws after opening `pages` pages. */
function opened(links: readonly BotItemLinkView[], pages: number) {
  return botItemLinkPage(links, pages * BOT_ITEM_LINK_ROWS)
}

describe('a Links list page', () => {
  it('runs newest first and adds older rows below, with exact counts', () => {
    const links = Array.from({ length: 120 }, (_, i) => worker(i))
    const first = opened(links, 1)
    expect(first.rows.map((row) => row.key).slice(0, 2)).toEqual([
      'dispatch:ctx_119',
      'dispatch:ctx_118'
    ])
    expect(first.rows).toHaveLength(50)
    expect(first.more).toBe(50)
    const second = opened(links, 2)
    // Show more keeps the first page on top and appends the next older rows.
    expect(second.rows.slice(0, 50)).toEqual(first.rows)
    expect(second.rows.at(-1)?.key).toBe('dispatch:ctx_20')
    expect(second.more).toBe(20)
    const all = opened(links, 3)
    expect(all.rows).toHaveLength(botItemLinkRows(links).length)
    expect(all.more).toBe(0)
  })

  it('builds rows from every link first: a newer bare PR link shows the older worker’s PR state', () => {
    const links: BotItemLinkView[] = [
      worker(0, 42),
      ...Array.from({ length: 60 }, (_, i) => worker(i + 1)),
      { kind: 'url', ref: 'https://github.com/acme/app/pull/42' }
    ]
    const rows = opened(links, 1).rows
    // The PR row is the newest (its bare link was linked last) and carries the worker's read.
    expect(rows[0]).toMatchObject({ kind: 'github', number: 42, title: 'Change 42', state: 'open' })
    expect(rows.filter((row) => row.kind === 'github')).toHaveLength(1)
    // 62 rows: 61 workers and one PR, counted as rows, not links.
    expect(opened(links, 1).more).toBe(botItemLinkRows(links).length - 50)
  })

  it('keeps a list that fits one page in its grouped order', () => {
    const links: BotItemLinkView[] = [worker(0), { kind: 'file', ref: 'a.md' }, worker(1)]
    expect(opened(links, 1)).toEqual({ rows: botItemLinkRows(links), more: 0 })
  })
})

describe('a worker chain on a Links page', () => {
  it('dates its PR by the chain’s newest step, as its worker row is', () => {
    const step = (ref: string): BotItemLinkView => ({ ...worker(0, 7), ref, latest: 'ctx_next' })
    const links: BotItemLinkView[] = [
      step('ctx_first'),
      ...Array.from({ length: 59 }, (_, i): BotItemLinkView => ({ kind: 'file', ref: `f${i}.md` })),
      step('ctx_next')
    ]
    const keys = opened(links, 1).rows.map((row) => row.key)
    expect(keys.slice(0, 2)).toEqual(['dispatch:ctx_first', 'pr:acme/app#7'])
  })
})

it('cuts the mobile preview after five ranked rows and preserves that order in filtered results', () => {
  const links: BotItemLinkView[] = [
    { ...worker(1, 42), title: 'Audit search', state: 'working' },
    { ...worker(2), title: 'Audit files', state: 'failed' },
    { ...worker(3), title: 'Audit history' },
    { ...worker(4, 43), title: 'Check links', state: 'working' },
    { kind: 'file', ref: 'notes/audit.md' },
    { kind: 'url', ref: 'https://example.com/audit' }
  ]
  const rows = botItemLinksByImportance(links)
  expect(botItemLinkPreview(rows).map((row) => row.key)).toEqual([
    'dispatch:ctx_4',
    'dispatch:ctx_1',
    'pr:acme/app#43',
    'pr:acme/app#42',
    'url:https://example.com/audit'
  ])
  expect(botItemLinkPreview(rows.slice(0, 4))).toHaveLength(4)
  expect(rows.slice(5).map((row) => row.key)).toEqual([
    'file:notes/audit.md',
    'dispatch:ctx_2',
    'dispatch:ctx_3'
  ])

  const index = botItemLinkSearchIndex(rows)
  expect(botItemLinkSearch(index, ' AUDIT ', 'all').rows.map((row) => row.key)).toEqual([
    'dispatch:ctx_1',
    'url:https://example.com/audit',
    'file:notes/audit.md',
    'dispatch:ctx_2',
    'dispatch:ctx_3'
  ])
  const result = botItemLinkSearch(index, ' AUDIT ', 'workers')
  expect(result.counts).toEqual({ all: 5, workers: 3, prs: 0, files: 1 })
  expect(result.rows.map((row) => row.key)).toEqual([
    'dispatch:ctx_1',
    'dispatch:ctx_2',
    'dispatch:ctx_3'
  ])
  expect(botItemLinkSearch(index, 'acme/app #42', 'prs').rows.map((row) => row.key)).toEqual([
    'pr:acme/app#42'
  ])
})

it('orders live workers, then PRs and other non-worker links, then non-live workers while keeping relative order within each group', () => {
  const prLink = (
    number: number,
    state: 'open' | 'draft' | 'merged' | 'closed'
  ): BotItemLinkView => ({
    kind: 'pr',
    ref: `acme/app#${number}`,
    pr: {
      shown: true,
      ref: `acme/app#${number}`,
      number,
      url: `https://github.com/acme/app/pull/${number}`,
      state,
      checks: null,
      review: null,
      title: `Audit PR ${number}`,
      checkedAt: 0
    }
  })
  const links: BotItemLinkView[] = [
    { ...worker(1), title: 'Audit older live', state: 'working' },
    { ...worker(2), title: 'Audit completed', state: 'completed' },
    { ...worker(3), title: 'Audit failed', state: 'failed' },
    { ...worker(4), title: 'Audit unknown', state: 'unknown' },
    { ...worker(5), title: 'Audit stopped', state: 'stopped' },
    { ...worker(6), title: 'Audit missing', state: 'missing' },
    prLink(10, 'merged'),
    prLink(11, 'open'),
    { kind: 'url', ref: 'https://github.com/acme/app/issues/77' },
    { kind: 'url', ref: 'https://example.com/audit-doc' },
    prLink(12, 'draft'),
    { kind: 'file', ref: 'docs/audit.md' },
    { kind: 'automation', ref: 'wait_1', name: 'Audit wait', active: true },
    { ...worker(7), title: 'Audit newer live', state: 'working' }
  ]
  const rows = botItemLinksByImportance(links)
  expect(rows.map((row) => row.key)).toEqual([
    // 1. Live workers (newest first)
    'dispatch:ctx_7',
    'dispatch:ctx_1',
    // 2. Non-worker links: open/draft PRs newest first, then other non-worker links newest first
    'pr:acme/app#12',
    'pr:acme/app#11',
    'automation:wait_1',
    'file:docs/audit.md',
    'url:https://example.com/audit-doc',
    'url:https://github.com/acme/app/issues/77',
    'pr:acme/app#10',
    // 3. Other workers: failed/stopped newest first, then completed/missing/unknown newest first
    'dispatch:ctx_5',
    'dispatch:ctx_3',
    'dispatch:ctx_6',
    'dispatch:ctx_4',
    'dispatch:ctx_2'
  ])
  expect(botItemLinkPreview(rows).map((row) => row.key)).toEqual([
    'dispatch:ctx_7',
    'dispatch:ctx_1',
    'pr:acme/app#12',
    'pr:acme/app#11',
    'automation:wait_1'
  ])
})

it('ranks empty and populated link lists when Array.prototype.toSorted is unavailable', () => {
  const original = Object.getOwnPropertyDescriptor(Array.prototype, 'toSorted')
  Object.defineProperty(Array.prototype, 'toSorted', {
    value: undefined,
    configurable: true,
    writable: true
  })
  try {
    expect(botItemLinksByImportance([])).toEqual([])
    const links: BotItemLinkView[] = [
      { ...worker(1), title: 'Finished', state: 'completed' },
      { ...worker(2, 10), title: 'Broken', state: 'failed' },
      { ...worker(3), title: 'Active', state: 'working' }
    ]
    expect(botItemLinksByImportance(links).map((row) => row.key)).toEqual([
      'dispatch:ctx_3',
      'pr:acme/app#10',
      'dispatch:ctx_2',
      'dispatch:ctx_1'
    ])
  } finally {
    if (original) {
      Object.defineProperty(Array.prototype, 'toSorted', original)
    } else {
      Reflect.deleteProperty(Array.prototype, 'toSorted')
    }
  }
})

it('keeps a session ahead of an open PR on both surfaces without exposing its ID in activity', () => {
  const ref = 'urn:orca:session:550e8400-e29b-41d4-a716-446655440000'
  const links: BotItemLinkView[] = [{ kind: 'url', ref }, worker(2, 3)]
  const session = {
    kind: 'session',
    address: 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'
  }
  expect(botItemLinkRows(links).find((row) => row.kind !== 'worker')).toMatchObject(session)
  expect(botItemLinksByImportance(links)[0]).toMatchObject(session)
  expect(isBotItemSessionWord(`url:${ref}`)).toBe(true)
  expect(isBotItemSessionWord(`file:${ref}`)).toBe(false)
  expect(botItemLinkNames([`url:${ref}`], links)[`url:${ref}`]).toBe('Agent session')
})
