import { describe, expect, it } from 'vitest'
import { sessionWorkerRest } from '../orchestration-session-workers'
import { botItemWorkerRow } from './bot-item-link-rows'
import { BotItemSchema } from './bot-item-schema'

function parsedWorker(link: Record<string, unknown>) {
  const item = BotItemSchema.parse({
    uid: 'u',
    number: 1,
    owner: { botId: 'b', name: null },
    title: 'Item',
    description: null,
    doneMeans: null,
    status: 'working',
    chat: { id: 'c', kind: 'chat', title: null },
    madeBy: null,
    question: null,
    closeNote: null,
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_1',
        latest: null,
        title: 'Worker',
        host: null,
        startedAt: 1,
        settledAt: null,
        report: null,
        pr: null,
        ...link
      }
    ],
    version: 1,
    lastEventId: 'e',
    othersLastEventId: 'e',
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    closedAt: null
  })
  const parsed = item.links[0]
  if (parsed?.kind !== 'dispatch') {
    throw new Error('dispatch link dropped')
  }
  const { state, unreported } = botItemWorkerRow(parsed)
  return unreported ? `${state}+unreported` : state
}

describe('an item worker whose turn is over', () => {
  it('reads as the chats tree reads it, across the host wire', () => {
    // No report and no open ask (#53968): never a spinner, and never "Asking" its bot.
    const ended = sessionWorkerRest({ state: 'working', activity: 'done' })
    expect(ended).toBe('unreported')
    expect(parsedWorker({ state: 'working', rest: ended })).toBe('running+unreported')
    const asking = sessionWorkerRest({ state: 'working', activity: 'done', pendingQuestion: true })
    expect(asking).toBe('asking-bot')
    expect(parsedWorker({ state: 'working', rest: asking })).toBe('asking-bot')
    expect(parsedWorker({ state: 'working', rest: 'needs-you' })).toBe('needs-you')
    // An older host sends no rest; a newer one's unknown rest is dropped, not the link.
    expect(parsedWorker({ state: 'working' })).toBe('running')
    expect(parsedWorker({ state: 'working', rest: 'later-kind' })).toBe('running')
    // A settled worker never shows a rest it had while open.
    expect(parsedWorker({ state: 'completed', rest: 'unreported' })).toBe('done')
  })
})
