import { expect, it, vi } from 'vitest'
import { readyTerminalForChat, type TerminalChatMove } from './terminal-chat-move'

type Status = NonNullable<ReturnType<TerminalChatMove['status']>>

const working = (turnStartedAt: number, id = 'conversation'): Status => ({
  state: 'working',
  stateStartedAt: turnStartedAt,
  turnStartedAt,
  providerSession: { key: 'session_id', id }
})
const FRAME = '─'.repeat(40)
const idle: Status = { ...working(1), state: 'done' }

function terminal(given: Partial<TerminalChatMove> & { status: () => Status | null }) {
  const events: string[] = []
  const move: TerminalChatMove = {
    agent: 'claude',
    conversationId: 'conversation',
    read: async () => ({ draft: 'half a thought', source: 'screen' }),
    press: async (key) => void events.push(key === '\x1b' ? 'stop' : 'recall'),
    ask: async ({ stops, loss }) => (events.push(`ask ${stops ? 'stop' : ''}${loss ?? ''}`), true),
    keep: async (words) => (events.push(`keep ${words}`), true),
    isCancelled: () => false,
    ...given
  }
  return { events, result: readyTerminalForChat(move) }
}

// Stopping or closing first loses the words when their save then fails.
it('leaves the reply running when the words cannot be saved', async () => {
  const { events, result } = terminal({ status: () => working(1), keep: async () => false })
  expect((await result).kind).toBe('unsaved')
  expect(events).toEqual(['ask stop'])
})

// A yes for one reply must not stop the next one, or another conversation in the same terminal.
it('asks again when another reply began while the person was answering', async () => {
  let status = working(1)
  const asked: string[] = []
  const { events, result } = terminal({
    status: () => status,
    ask: async () => {
      asked.push(`turn ${status.turnStartedAt}`)
      status = asked.length === 1 ? working(2) : working(3, 'another conversation')
      return true
    }
  })
  expect((await result).kind).toBe('unknown')
  expect(asked).toEqual(['turn 1', 'turn 2'])
  expect(events).toEqual([])
})

// A missing status or unreadable screen read as "nothing there" closes over a reply or words.
it('closes nothing when the status or the screen is not known', async () => {
  const noStatus = terminal({ status: () => null })
  const noScreen = terminal({
    status: () => idle,
    read: async () => ({ source: 'screen-unavailable' })
  })
  expect((await noStatus.result).kind).toBe('unknown')
  expect((await noScreen.result).kind).toBe('unknown')
  expect([...noStatus.events, ...noScreen.events]).toEqual([])
})

// Claude sends its queued messages the moment it is stopped, so they are taken back and saved first.
it('takes queued messages back and saves them before stopping', async () => {
  vi.useFakeTimers()
  try {
    let status = working(1)
    let queued = true
    const { events, result } = terminal({
      status: () => status,
      read: async () =>
        queued
          ? {
              draft: 'half',
              source: 'screen',
              tail: ['❯ two', '  ⎿  Queued · ctrl+x ctrl+s', FRAME, '❯', FRAME, '  mode']
            }
          : { draft: 'one\ntwo\nhalf', source: 'screen', tail: [] },
      press: async (key) => {
        events.push(key === '\x1b' ? 'stop' : 'recall')
        queued = false
        status = key === '\x1b' ? idle : status
      }
    })
    await vi.runAllTimersAsync()
    const ready = await result
    expect(ready.kind).toBe('ready')
    expect(events.slice(0, 5)).toEqual([
      'ask stop',
      'keep half',
      'recall',
      'keep one\ntwo\nhalf',
      'stop'
    ])
    status = working(2)
    expect(ready.kind === 'ready' && ready.mayClose()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
