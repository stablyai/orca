import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  approval,
  marker,
  openChat,
  openingBatch,
  reply,
  settle,
  shownPromptIds,
  tailPage,
  type OpenStep
} from './agent-session-current-requests-open.test-fixture'

const A = 'session-a'
const B = 'session-b'

function cardsAt(trace: OpenStep[]): string[] {
  return trace.map((step) => `${step.step}:[${step.cards.join(',')}]:${step.authority ?? '-'}`)
}

function logTrace(name: string, trace: OpenStep[]): void {
  if (process.env.ORCA_CURRENT_REQUESTS_TRACE) {
    console.info(`TRACE ${name} ${JSON.stringify(trace)}`)
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('opening a chat: the pending card across history, opening marker and first answer', () => {
  it('cold, request still live: the card stays drawn through every step', async () => {
    const pending = approval('a1', 2)
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [reply('r1', 1), pending]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    chat.answer('answer', opening, [pending])
    await settle()
    logTrace('cold-live', chat.trace)
    expect(cardsAt(chat.trace)).toEqual(['history:[a1]:-', 'marker:[a1]:-', 'answer:[a1]:v1'])
    chat.dispose()
  })

  it('cold, request resolved since the history read: the card goes once, on the answer', async () => {
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [approval('a1', 2)]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    chat.answer('answer', opening, [])
    await settle()
    logTrace('cold-resolved', chat.trace)
    expect(cardsAt(chat.trace)).toEqual(['history:[a1]:-', 'marker:[a1]:-', 'answer:[]:v1'])
    chat.dispose()
  })

  it('cold, no request: no card at any step', async () => {
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [reply('r1', 1)]) })
    await settle()
    chat.emit('marker', openingBatch(A, 1, opening))
    await settle()
    chat.answer('answer', opening, [])
    await settle()
    logTrace('cold-none', chat.trace)
    expect(chat.trace.every((step) => step.cards.length === 0)).toBe(true)
    chat.dispose()
  })

  it('a history prompt the host no longer lists as actionable is never drawn', async () => {
    const opening = marker(A, 'v1')
    const chat = openChat({
      sessionId: A,
      page: tailPage(A, [approval('old', 2)], { actionablePromptIds: [] })
    })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    chat.answer('answer', opening, [])
    await settle()
    logTrace('superseded', chat.trace)
    expect(chat.trace.every((step) => step.cards.length === 0)).toBe(true)
    chat.dispose()
  })

  it('a history page without the actionable list (older host, or over 8 KB) keeps no rows past the marker', async () => {
    const opening = marker(A, 'v1')
    const page = tailPage(A, [approval('legacy', 2)], { actionablePromptIds: undefined })
    expect(page.actionablePromptIds).toBeUndefined()
    const chat = openChat({ sessionId: A, page })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    chat.answer('answer', opening, [])
    await settle()
    logTrace('actionable-list-omitted', chat.trace)
    // Not eligible: today's first-marker clearing stays, so this case still flickers (recorded scope).
    expect(cardsAt(chat.trace)).toEqual(['history:[legacy]:-', 'marker:[]:-', 'answer:[]:v1'])
    chat.dispose()
  })

  it('a resolution the stream delivers before the first answer removes the card', async () => {
    const pending = approval('a1', 2)
    const resolved = {
      ...pending,
      revision: 2,
      sequence: 3,
      body: {
        ...pending.body,
        resolution: {
          state: 'resolved' as const,
          selectedOptionId: 'allow',
          resolvedBy: null,
          resolvedAt: 3
        }
      }
    } as typeof pending
    vi.useFakeTimers()
    const opening = marker(A, 'v1')
    const next = marker(A, 'v2', { revision: 2 })
    const chat = openChat({ sessionId: A, page: tailPage(A, [pending]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    // The first read is still out 2.5 s later when the stream resolves the prompt.
    await vi.advanceTimersByTimeAsync(2_500)
    chat.emit('resolved', openingBatch(A, 3, next, [resolved]))
    await settle()
    // The superseded v1 read answers late, then the v2 read answers.
    chat.answer('late-v1', opening, [pending], 0)
    await settle()
    chat.answer('answer-v2', next, [])
    await settle()
    logTrace('resolved-in-stream-during-delay', chat.trace)
    expect(cardsAt(chat.trace)).toEqual(
      expect.arrayContaining(['history:[a1]:-', 'marker:[a1]:-', 'resolved:[]:-'])
    )
    expect(chat.trace.slice(chat.trace.findIndex((step) => step.step === 'resolved'))).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ cards: ['a1'] })])
    )
    expect(shownPromptIds(chat.state())).toEqual([])
    chat.dispose()
  })
})

describe('the first answer is late, fails or never comes', () => {
  it('late by 2.5 s: the card holds steady until the answer lands', async () => {
    vi.useFakeTimers()
    const pending = approval('a1', 2)
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [pending]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    await vi.advanceTimersByTimeAsync(2_500)
    chat.answer('answer', opening, [pending])
    await settle()
    logTrace('late', chat.trace)
    expect(cardsAt(chat.trace)).toEqual(['history:[a1]:-', 'marker:[a1]:-', 'answer:[a1]:v1'])
    chat.dispose()
  })

  it('a failed read retries; the card holds, then the retry answers', async () => {
    vi.useFakeTimers()
    const pending = approval('a1', 2)
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [pending]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    chat.fail('failed', new Error('connection reset'))
    await settle()
    // Logged before any assertion, so a failing run still shows the steps up to the failure.
    logTrace('failed-before-retry', chat.trace)
    expect(shownPromptIds(chat.state())).toEqual(['a1'])
    expect(chat.state().requestAuthority).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(chat.reads.length).toBeGreaterThanOrEqual(2)
    chat.answer('retry-answer', opening, [pending])
    await settle()
    logTrace('failed-then-retried', chat.trace)
    expect(shownPromptIds(chat.state())).toEqual(['a1'])
    expect(chat.state().requestAuthority?.version).toBe('v1')
    chat.dispose()
  })

  it('a read that never answers leaves the history card, without host authority', async () => {
    vi.useFakeTimers()
    const pending = approval('a1', 2)
    const opening = marker(A, 'v1')
    const chat = openChat({ sessionId: A, page: tailPage(A, [pending]) })
    await settle()
    chat.emit('marker', openingBatch(A, 2, opening))
    await settle()
    await vi.advanceTimersByTimeAsync(60_000)
    logTrace('never', chat.trace)
    expect(shownPromptIds(chat.state())).toEqual(['a1'])
    expect(chat.state().requestAuthority).toBeUndefined()
    chat.dispose()
  })
})

describe('reopening and switching chats', () => {
  it('a warm reopen with the same marker changes nothing', async () => {
    const pending = approval('a1', 2)
    const opening = marker(A, 'v1')
    const first = openChat({ sessionId: A, page: tailPage(A, [pending]) })
    await settle()
    first.emit('marker', openingBatch(A, 2, opening))
    await settle()
    first.answer('answer', opening, [pending])
    await settle()
    first.dispose()
    const warm = openChat({ sessionId: A, retained: first.state() })
    await settle()
    warm.emit('marker', openingBatch(A, 2, opening))
    await settle()
    logTrace('warm', warm.trace)
    expect(warm.trace).toEqual([])
    expect(shownPromptIds(warm.state())).toEqual(['a1'])
  })

  it('A → B → A with answers crossing: each chat draws only its own card', async () => {
    const aCard = approval('a1', 2)
    const bCard = approval('b1', 2)
    const aMarker = marker(A, 'va', { owner: 'owner-a' })
    const bMarker = marker(B, 'vb', { owner: 'owner-b', publisher: 'publisher-b' })
    const a = openChat({ sessionId: A, page: tailPage(A, [aCard]) })
    await settle()
    a.emit('marker', openingBatch(A, 2, aMarker))
    await settle()
    // Leaves A before its first answer.
    a.dispose()
    const b = openChat({ sessionId: B, page: tailPage(B, [bCard]) })
    await settle()
    b.emit('marker', openingBatch(B, 2, bMarker))
    await settle()
    // A's late answer lands after its reader stopped; B's answer lands too.
    a.answer('late-a', aMarker, [aCard])
    b.answer('answer-b', bMarker, [bCard])
    await settle()
    const aAgain = openChat({ sessionId: A, page: tailPage(A, [aCard]) })
    await settle()
    aAgain.emit('marker', openingBatch(A, 2, aMarker))
    await settle()
    aAgain.answer('answer-a', aMarker, [aCard])
    await settle()
    logTrace('switch-a', [...a.trace, ...aAgain.trace])
    logTrace('switch-b', b.trace)
    expect(a.trace.map((step) => step.step)).not.toContain('late-a')
    expect(
      [...a.trace, ...aAgain.trace].every((step) => step.cards.every((id) => id === 'a1'))
    ).toBe(true)
    expect(b.trace.every((step) => step.cards.every((id) => id === 'b1'))).toBe(true)
    expect(shownPromptIds(aAgain.state())).toEqual(['a1'])
    expect(shownPromptIds(b.state())).toEqual(['b1'])
    b.dispose()
    aAgain.dispose()
  })
})
