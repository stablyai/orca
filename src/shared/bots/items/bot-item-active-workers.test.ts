import { describe, expect, it } from 'vitest'
import { botItemActiveWorkerCount } from './bot-item-active-workers'
import type { BotItemLinkView, BotItemWorkerState } from './bot-items'
import { makeTestBotItem } from './bot-item.test-fixture'

function dispatchLink(
  ref: string,
  state: BotItemWorkerState,
  extra: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>> = {}
): Extract<BotItemLinkView, { kind: 'dispatch' }> {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: `Worker ${ref}`,
    state,
    host: null,
    startedAt: 1_000,
    settledAt: state === 'working' || state === 'unknown' ? null : 2_000,
    report: null,
    pr: null,
    ...extra
  }
}

describe('botItemActiveWorkerCount', () => {
  it('counts each active running linked worker once on an open item', () => {
    const item = makeTestBotItem(42, {
      status: 'working',
      links: [
        dispatchLink('d1', 'working'),
        dispatchLink('d2', 'working'),
        dispatchLink('d3', 'working')
      ]
    })
    expect(botItemActiveWorkerCount(item)).toBe(3)
  })

  it('counts active workers on any open item status and ignores non-dispatch links', () => {
    const links: BotItemLinkView[] = [
      dispatchLink('d1', 'working'),
      { kind: 'pr', ref: 'stablyai/orca#93679', pr: null },
      { kind: 'url', ref: 'https://github.com/stablyai/orca/issues/93679' },
      { kind: 'file', ref: 'notes.md' },
      { kind: 'automation', ref: 'auto-1', name: 'CI wait', active: true }
    ]
    expect(botItemActiveWorkerCount(makeTestBotItem(1, { status: 'working', links }))).toBe(1)
    expect(botItemActiveWorkerCount(makeTestBotItem(2, { status: 'needs_you', links }))).toBe(1)
    expect(botItemActiveWorkerCount(makeTestBotItem(3, { status: 'waiting', links }))).toBe(1)
    expect(botItemActiveWorkerCount(makeTestBotItem(4, { status: 'planned', links }))).toBe(1)
  })

  it('drops finished, failed, stopped, missing, and idle/paused workers down to zero', () => {
    expect(
      botItemActiveWorkerCount(
        makeTestBotItem(42, {
          links: [
            dispatchLink('d1', 'working'),
            dispatchLink('d2', 'completed'),
            dispatchLink('d3', 'failed'),
            dispatchLink('d4', 'stopped'),
            dispatchLink('d5', 'missing'),
            dispatchLink('d6', 'working', { idle: true })
          ]
        })
      )
    ).toBe(1)

    expect(
      botItemActiveWorkerCount(
        makeTestBotItem(42, {
          links: [
            dispatchLink('d1', 'completed'),
            dispatchLink('d2', 'failed'),
            dispatchLink('d3', 'stopped'),
            dispatchLink('d4', 'working', { idle: true })
          ]
        })
      )
    ).toBe(0)
  })

  it('deduplicates duplicate link entries and follow-up/retry worker chains', () => {
    const duplicate = makeTestBotItem(42, {
      links: [dispatchLink('d1', 'working'), dispatchLink('d1', 'working')]
    })
    expect(botItemActiveWorkerCount(duplicate)).toBe(1)

    const followUpBothLinked = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'working', { latest: 'd2' }),
        dispatchLink('d2', 'working', { latest: null })
      ]
    })
    expect(botItemActiveWorkerCount(followUpBothLinked)).toBe(1)

    const supersededFailedAndActiveRetry = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'failed', { latest: null }),
        dispatchLink('d2', 'working', { latest: null })
      ]
    })
    expect(botItemActiveWorkerCount(supersededFailedAndActiveRetry)).toBe(1)

    const supersededChainWithStaleAncestor = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'failed', { latest: 'd2' }),
        dispatchLink('d2', 'working', { latest: null })
      ]
    })
    expect(botItemActiveWorkerCount(supersededChainWithStaleAncestor)).toBe(1)

    const supersededWorkingWithCompletedHead = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'working', { latest: 'd2' }),
        dispatchLink('d2', 'completed', { latest: null })
      ]
    })
    expect(botItemActiveWorkerCount(supersededWorkingWithCompletedHead)).toBe(0)

    const completedHeadBeforeAncestor = makeTestBotItem(42, {
      links: [
        dispatchLink('d2', 'completed', { latest: null }),
        dispatchLink('d1', 'working', { latest: 'd2' })
      ]
    })
    expect(botItemActiveWorkerCount(completedHeadBeforeAncestor)).toBe(0)

    const multiHopTransitive = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'working', { latest: 'd2' }),
        dispatchLink('d2', 'working', { latest: 'd3' }),
        dispatchLink('d3', 'working', { latest: null })
      ]
    })
    expect(botItemActiveWorkerCount(multiHopTransitive)).toBe(1)
  })

  it('returns 0 for closed items even when dispatch links report working', () => {
    const links = [dispatchLink('d1', 'working'), dispatchLink('d2', 'working')]
    expect(botItemActiveWorkerCount(makeTestBotItem(42, { status: 'done', links }))).toBe(0)
    expect(botItemActiveWorkerCount(makeTestBotItem(43, { status: 'canceled', links }))).toBe(0)
  })

  it('returns 0 when live worker state is unavailable or host is offline', () => {
    const unknownOnly = makeTestBotItem(42, {
      links: [dispatchLink('d1', 'unknown'), dispatchLink('d2', 'unknown')]
    })
    expect(botItemActiveWorkerCount(unknownOnly)).toBe(0)

    const workingOffline = makeTestBotItem(42, {
      links: [dispatchLink('d1', 'working'), dispatchLink('d2', 'working')]
    })
    expect(botItemActiveWorkerCount(workingOffline, { available: false })).toBe(0)
  })

  it('counts active remote/paired-server workers and excludes unreachable ones', () => {
    const item = makeTestBotItem(42, {
      links: [
        dispatchLink('d1', 'working', { host: 'Studio', hostEnvironmentId: 'studio' }),
        dispatchLink('d2', 'working'),
        dispatchLink('d3', 'unknown', { host: 'Offline box', hostEnvironmentId: 'offline-box' })
      ]
    })
    expect(botItemActiveWorkerCount(item)).toBe(2)
  })
})
