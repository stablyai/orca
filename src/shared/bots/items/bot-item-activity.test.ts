import { expect, it } from 'vitest'
import { botItemActivity, botItemWorkerMs, botItemWorkerStatus } from './bot-item-activity'
import type { BotItemEvent, BotItemLinkView } from './bot-items'

type DispatchLink = Extract<BotItemLinkView, { kind: 'dispatch' }>

const worker = (ref: string, fields: Partial<DispatchLink>): DispatchLink => ({
  kind: 'dispatch',
  ref,
  latest: null,
  title: ref,
  state: 'completed',
  host: null,
  startedAt: 100,
  settledAt: 400,
  report: null,
  pr: null,
  ...fields
})
const event = (id: string, at: number, kind: 'made' | 'linked', links: string[]): BotItemEvent => ({
  id,
  at,
  kind,
  actor: { kind: 'bot', botId: 'bot', chatId: 'chat' },
  data: { links }
})
const activity = (links: BotItemLinkView[], events: BotItemEvent[]): string[] =>
  botItemActivity({ status: 'working', question: null, links }, events).map(({ key }) => key)

it('shows each worker once, at its start, whatever its state or follow-ups', () => {
  const links = [
    worker('done', {}),
    worker('running', { state: 'working', startedAt: 300, settledAt: null }),
    worker('first', { latest: 'next', startedAt: 200 }),
    worker('next', { startedAt: 200 }),
    worker('unreadable', { state: 'unknown', startedAt: null, settledAt: null })
  ]
  const linked = event('e2', 250, 'linked', ['dispatch:unreadable'])
  expect(activity(links, [event('e1', 50, 'made', []), linked])).toEqual([
    'e1',
    'done:worker',
    expect.stringMatching(/^(first|next):worker$/),
    'unreadable:worker',
    'running:worker'
  ])
})

it('adds no row for a worker whose record is gone, and keeps the events around it', () => {
  const gone = worker('ctx_af07', {
    state: 'missing',
    title: null,
    startedAt: null,
    settledAt: null
  })
  const events = [
    event('e1', 50, 'made', ['dispatch:ctx_af07']),
    event('e2', 60, 'linked', ['pr:1'])
  ]
  expect(activity([gone], events)).toEqual(['e1', 'e2'])
})

it('counts time only for a worker known to be working', () => {
  const running = worker('w', { state: 'working', settledAt: null })
  expect([botItemWorkerMs(running, 1_100), botItemWorkerMs(running, 2_100)]).toEqual([1_000, 2_000])
  // A recorded end must not stand in for one that can't be confirmed.
  const unreadable = worker('w', { state: 'unknown', settledAt: 400 })
  expect(botItemWorkerStatus(unreadable)).toBe('unknown')
  expect([botItemWorkerMs(unreadable, 1_100), botItemWorkerMs(unreadable, 2_100)]).toEqual([
    null,
    null
  ])
})
