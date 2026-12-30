import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createTerminalCloseGate,
  readyTerminalForChat,
  type TerminalChatMove
} from './terminal-chat-move'

type Status = NonNullable<ReturnType<TerminalChatMove['status']>>
type Read = Awaited<ReturnType<TerminalChatMove['read']>>

const FRAME = '─'.repeat(40)
const BOX = [FRAME, '❯', FRAME, '  mode']
const status = (state: Status['state'], turnStartedAt = 1, id = 'conversation'): Status => ({
  state,
  stateStartedAt: turnStartedAt,
  turnStartedAt,
  providerSession: { key: 'session_id', id }
})
const line = (draft: string, typed = 1, above = '● reply'): Read => ({
  source: 'screen',
  tail: [above, ...BOX],
  composer: { line: draft, typed }
})

/** An agent's terminal as the move sees it; `on` changes it while the move waits for an answer. */
function terminal(given: {
  status: Status | null
  read: Read
  on?: Partial<Record<'ask' | 'keep' | 'stop' | 'recall', () => void>>
  saves?: boolean
}) {
  const now = { status: given.status, read: given.read }
  const events: string[] = []
  const typed = () => {
    now.read = now.read?.composer
      ? { ...now.read, composer: { ...now.read.composer, typed: now.read.composer.typed + 1 } }
      : now.read
  }
  const result = readyTerminalForChat({
    agent: 'claude',
    conversationId: 'conversation',
    read: async () => now.read,
    status: () => now.status,
    press: async (key) => {
      const kind = key === '\x1b' ? 'stop' : 'recall'
      events.push(kind)
      typed()
      given.on?.[kind]?.()
    },
    ask: async ({ stops, loss }) => {
      events.push(`ask ${[stops ? 'stop' : '', loss ?? ''].join(' ').trim()}`)
      given.on?.ask?.()
      return events.filter((event) => event.startsWith('ask')).length < 4
    },
    keep: async (words) => {
      events.push(`keep ${words}`)
      given.on?.keep?.()
      return given.saves ?? true
    },
    isCancelled: () => false
  })
  const settle = async () => {
    await vi.runAllTimersAsync()
    return result
  }
  return { now, events, settle }
}

const once = (run: () => void) => {
  let ran = false
  return () => {
    if (!ran) {
      ran = true
      run()
    }
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

// Stopping or closing first loses the words when their save then fails.
it('leaves the reply running when the words cannot be saved', async () => {
  const move = terminal({ status: status('working'), read: line('half'), saves: false })
  expect((await move.settle()).kind).toBe('unsaved')
  expect(move.events).toEqual(['ask stop', 'keep half'])
})

// A yes for one reply must not stop the next one, or another conversation in the same terminal.
it('asks again for a reply that began meanwhile, and leaves another conversation alone', async () => {
  const move = terminal({ status: status('working'), read: line('half') })
  move.now.status = status('working')
  const next = terminal({
    status: status('working'),
    read: line('half'),
    on: {
      ask: once(() => (next.now.status = status('working', 2))),
      keep: () => (next.now.status = status('working', 3, 'another conversation'))
    }
  })
  expect((await next.settle()).kind).toBe('unknown')
  expect(next.events).toEqual(['ask stop', 'ask stop', 'keep half'])
})

// Up and Escape sent into a turn that began while the words were saved change that turn.
it('presses nothing in a turn that replaced the agreed one while saving', async () => {
  const queued = '  ⎿  Queued · ctrl+x ctrl+s to send now'
  const move = terminal({
    status: status('working'),
    read: line('half', 1, queued),
    on: { keep: once(() => (move.now.status = status('working', 2))) }
  })
  await move.settle()
  expect(move.events.slice(0, 3)).toEqual(['ask stop', 'keep half', 'ask stop'])
})

// Someone answers the question: the agent goes on in the same turn and closing would kill it.
it('does not close over an agent that resumed after its question', async () => {
  const move = terminal({ status: status('waiting'), read: line('') })
  const ready = await move.settle()
  expect(move.events).toEqual(['ask stop', 'keep '])
  expect(ready.kind === 'ready' && ready.mayClose()).toBe(true)
  move.now.status = status('working')
  expect(ready.kind === 'ready' && ready.mayClose()).toBe(false)
  expect(ready.kind === 'ready' && (await ready.holds())).toBe(false)
})

// Text typed on another device while the first words were being saved was closed over.
it('saves a late edit before it is ready, and is not ready once more is typed', async () => {
  const move = terminal({
    status: status('done'),
    read: line('half'),
    on: { keep: once(() => (move.now.read = line('half, late edit', 2))) }
  })
  const ready = await move.settle()
  expect(move.events).toEqual(['keep half', 'keep half, late edit'])
  move.now.read = line('half, late edit!', 3)
  expect(ready.kind === 'ready' && (await ready.holds())).toBe(false)
})

// Another device's close can hold the terminal; closing anyway would race it.
it('does not hold a terminal the host says another attempt holds', async () => {
  const move = terminal({ status: status('done'), read: line('half') })
  const ready = await move.settle()
  move.now.read = { ...line('half'), closing: { typed: 1, claimed: false } }
  expect(ready.kind === 'ready' && (await ready.holds('desk'))).toBe(false)
  expect(ready.kind === 'ready' && (await ready.claimHold('desk'))).toBe('busy')
})

// A competing foreign hold on an unchanged revision used to spin ready() thousands of times.
it('stops without spinning on a foreign hold, while still refreshing genuine late edits', async () => {
  let busyReads = 0
  let busyRefused = 0
  const busyGate = createTerminalCloseGate(
    async () => {
      const settled = await readyTerminalForChat({
        agent: 'codex',
        conversationId: 'conversation',
        read: async (closing) => {
          busyReads += 1
          return closing
            ? { ...line('half', 1), closing: { typed: 1, claimed: false } }
            : line('half', 1)
        },
        status: () => status('done'),
        press: async () => {},
        ask: async () => true,
        keep: async () => true,
        isCancelled: () => false
      })
      return settled.kind === 'ready' ? settled : null
    },
    () => {
      busyRefused += 1
    }
  )
  expect(await busyGate.prepare(true)).toBe(true)
  const readsBeforeClaim = busyReads
  expect(await busyGate.claim('desk')).toBeNull()
  expect(busyReads - readsBeforeClaim).toBe(1)
  expect(busyRefused).toBe(1)

  // Genuine late edit to revision 4 must still re-read, save the late words, and claim revision 4.
  let current = line('half', 1)
  const kept: string[] = []
  let readyCalls = 0
  const editGate = createTerminalCloseGate(async () => {
    readyCalls += 1
    const settled = await readyTerminalForChat({
      agent: 'codex',
      conversationId: 'conversation',
      read: async (closing) => {
        const typed = current?.composer?.typed ?? 0
        return closing
          ? { ...current, closing: { typed, claimed: closing.typed === typed } }
          : current
      },
      status: () => status('done'),
      press: async () => {},
      ask: async () => true,
      keep: async (words) => kept.push(words) > 0,
      isCancelled: () => false
    })
    return settled.kind === 'ready' ? settled : null
  })
  expect(await editGate.prepare(true)).toBe(true)
  current = line('half, rev 4', 4)
  expect(await editGate.claim('desk')).toEqual({ typed: 4 })
  expect(readyCalls).toBe(2)
  expect(kept).toContain('half, rev 4')
})

// The next picture can carry the same label as the one the person agreed to lose.
it('asks again for another picture under the same label', async () => {
  const move = terminal({
    status: status('done'),
    read: line('[Image #1]'),
    on: { ask: once(() => (move.now.read = line('[Image #1]', 3))) }
  })
  expect((await move.settle()).kind).toBe('ready')
  expect(move.events).toEqual(['ask picture', 'ask picture', 'keep '])
})

// A missing status or unreadable screen read as "nothing there" closes over a reply or words.
it('takes nothing for empty that it could not read', async () => {
  const noStatus = terminal({ status: null, read: line('') })
  const noScreen = terminal({ status: status('done'), read: { source: 'screen-unavailable' } })
  expect((await noStatus.settle()).kind).toBe('unknown')
  expect((await noScreen.settle()).kind).toBe('unknown')
  expect([...noStatus.events, ...noScreen.events]).toEqual([])

  const olderHost = terminal({ status: status('done'), read: { source: 'screen', tail: BOX } })
  const hidden = terminal({
    status: status('done'),
    read: { ...line(''), composer: { line: null, typed: 1 } }
  })
  await olderHost.settle()
  await hidden.settle()
  expect([olderHost.events[0], hidden.events[0]]).toEqual(['ask text', 'ask text'])

  // The notice of a queue stands above a box too tall for the read.
  const outOfView = terminal({
    status: status('working'),
    read: { ...line('half'), tail: ['tall', FRAME] }
  })
  expect((await outOfView.settle()).kind).toBe('unknown')
  expect(outOfView.events).not.toContain('stop')
})

// Claude sends its queued messages the moment it is stopped, so they are taken back and saved first.
it('takes queued messages back and saves them before stopping', async () => {
  const move = terminal({
    status: status('working'),
    read: line('half', 1, '  ⎿  Queued · ctrl+x ctrl+s to send now'),
    on: {
      recall: () => (move.now.read = line('one\ntwo\nhalf', 2)),
      stop: () => (move.now.status = status('done'))
    }
  })
  expect((await move.settle()).kind).toBe('ready')
  expect(move.events).toEqual([
    'ask stop',
    'keep half',
    'recall',
    'keep one\ntwo\nhalf',
    'stop',
    'keep one\ntwo\nhalf'
  ])
})
