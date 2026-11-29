import { describe, expect, it } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import {
  approval,
  marker,
  openChat,
  openingBatch,
  settle,
  shownPromptIds,
  tailPage
} from './agent-session-current-requests-open.test-fixture'
import { qualifyRequestMarker } from './agent-session-current-requests-reader'
import type { AgentSessionCurrentRequestsMarker } from './agent-session-current-requests-wire'

const S = 'session-a'
const a1 = approval('a1', 2)

/** Opens a qualified chat (whole listed card, same epoch and fence) and delivers `first` as its opening frame. */
async function openWith(first: AgentSessionSubscribeEvent) {
  const chat = openChat({ sessionId: S, page: tailPage(S, [a1]) })
  await settle()
  chat.emit('opening', first)
  await settle()
  return chat
}

function liveFrame(
  sequence: number,
  m: AgentSessionCurrentRequestsMarker
): AgentSessionSubscribeEvent {
  return { ...openingBatch(S, sequence, m), sessionId: S }
}

describe('which markers the live read lets through, before the reducer and the reader', () => {
  it('control: a marker for this session on its own epoch is observed and keeps the card', async () => {
    const chat = await openWith(openingBatch(S, 2, marker(S, 'v1')))
    expect(chat.reads).toHaveLength(1)
    expect(chat.state().requestMarker?.version).toBe('v1')
    expect(shownPromptIds(chat.state())).toEqual(['a1'])
    chat.dispose()
  })

  it.each([
    ['an epoch other than the frame’s', marker(S, 'x1', { epoch: 'epoch-z' })],
    [
      'an unsupported contract',
      { ...marker(S, 'x1'), contract: 'agent-session.current-requests.v0' } as never
    ],
    ['another session', marker('session-other', 'x1')]
  ])(
    'an opening marker for %s acts as absent',
    async (_name, m: AgentSessionCurrentRequestsMarker) => {
      const chat = await openWith(openingBatch(S, 2, m))
      expect(chat.reads).toHaveLength(0)
      expect(chat.state().requestMarker).toBeUndefined()
      // Markerless, as an older host opens: history decides.
      expect(shownPromptIds(chat.state())).toEqual(['a1'])
      chat.dispose()
    }
  )

  it('a live marker on an epoch other than the frame’s acts as absent', async () => {
    const chat = await openWith(openingBatch(S, 2, marker(S, 'v1')))
    chat.emit('live', liveFrame(3, marker(S, 'v2', { revision: 2, epoch: 'epoch-z' })))
    await settle()
    expect(chat.reads).toHaveLength(1)
    expect(chat.state().requestMarker?.version).toBe('v1')
    chat.dispose()
  })

  it('a frame claiming another session, carrying a marker for this one, has its marker dropped', async () => {
    const chat = await openWith({
      ...openingBatch(S, 2, marker(S, 'v1')),
      sessionId: 'session-other'
    })
    expect(chat.reads).toHaveLength(0)
    expect(chat.state().requestMarker).toBeUndefined()
    chat.dispose()
  })
})

describe('qualifying a frame', () => {
  it('returns a frame without a marker as the same object', () => {
    const frame: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: S,
      batch: {
        cursor: { epoch: 'epoch-a', sequence: 1 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    }
    expect(qualifyRequestMarker(frame, S)).toBe(frame)
  })

  it('returns a qualified frame as the same object, and copies only to drop a marker', () => {
    const qualified = openingBatch(S, 2, marker(S, 'v1'))
    expect(qualifyRequestMarker(qualified, S)).toBe(qualified)
    const foreign = openingBatch(S, 2, marker('session-other', 'x1'))
    const dropped = qualifyRequestMarker(foreign, S)
    expect(dropped).not.toBe(foreign)
    expect(dropped && 'currentRequests' in dropped).toBe(false)
  })
})
