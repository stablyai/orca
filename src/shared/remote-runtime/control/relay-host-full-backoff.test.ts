import { describe, expect, it } from 'vitest'
import { RelayOuterError } from '../relay/client/relay-e2ee-link'
import { relayRefusedForRoom } from './relay-host-full-backoff'
import { RelayRuntimeDialMemory } from './remote-runtime-relay-dial-memory'

const full = () => new RelayOuterError(4429, true, 'relay connection rejected')
const SECOND = 1_000

function dialMemory(random = 0.5) {
  const clock = { now: 0 }
  const memory = new RelayRuntimeDialMemory(
    () => clock.now,
    () => random
  )
  return { clock, memory }
}

/** The waits after each of `count` refusals in a row, each dialed as soon as the last wait ends. */
function waits(random: number, count: number): number[] {
  const { clock, memory } = dialMemory(random)
  return Array.from({ length: count }, () => {
    memory.noteDialFailed(full())
    const wait = memory.hostFull.remainingMs()
    clock.now += wait
    return wait / SECOND
  })
}

describe('a host at its connection limit', () => {
  it.each([
    [
      'trouble of the relay’s own',
      new RelayOuterError(4429, false, 'relay temporarily unavailable')
    ],
    [
      'the same, said in its hello',
      new RelayOuterError(4429, true, 'relay temporarily unavailable')
    ],
    ['a link cut for its backlog', new RelayOuterError(4429, false, 'wedged relay link')],
    ['a close with no reason', new RelayOuterError(4429, true, '')],
    ['an offline host', new RelayOuterError(4404, true, 'relay connection rejected')],
    ['a dropped network', new Error('socket failed')]
  ])('is not told from %s', (_name, error) => {
    expect(relayRefusedForRoom(error)).toBe(false)
  })

  it('is told from the refusal of a kept credential; a refused invite is only paced', () => {
    expect(relayRefusedForRoom(full())).toBe(true)
    const kept = dialMemory().memory
    kept.noteDialFailed(full(), 'resume')
    expect([kept.hostFull.isFull(), kept.hostFull.remainingMs()]).toEqual([true, 5 * SECOND])
    const invited = dialMemory().memory
    invited.noteDialFailed(full(), 'invite')
    expect([invited.hostFull.isFull(), invited.hostFull.remainingMs()]).toEqual([false, 5 * SECOND])
  })

  it('is dialed after twice the last wait, up to a minute, a quarter either way', () => {
    expect(waits(0.5, 6)).toEqual([5, 10, 20, 40, 60, 60])
    expect(waits(0, 6)).toEqual([3.75, 7.5, 15, 30, 45, 45])
    expect(waits(1, 6)).toEqual([6.25, 12.5, 25, 50, 75, 75])
  })

  it.each([
    ['goes offline', new RelayOuterError(4404, true, 'relay connection rejected')],
    [
      'meets trouble of the relay’s own',
      new RelayOuterError(4429, true, 'relay temporarily unavailable')
    ],
    ['can’t be reached', new Error('socket failed')]
  ])('no longer reads as full once a dial %s', (_name, error) => {
    const { memory } = dialMemory()
    memory.noteDialFailed(full())
    expect(memory.hostFull.isFull()).toBe(true)
    memory.noteDialFailed(error)
    expect(memory.hostFull.isFull()).toBe(false)
    expect(memory.hostFull.remainingMs()).toBe(0)
  })

  it('is dialed at once when the user asks, but not again right after that is refused', () => {
    const { clock, memory } = dialMemory()
    memory.noteDialFailed(full())
    clock.now = 2 * SECOND
    memory.hostFull.lift()
    expect(memory.hostFull.remainingMs()).toBe(0)
    memory.noteDialFailed(full())
    memory.hostFull.lift()
    expect(memory.hostFull.remainingMs()).toBe(10 * SECOND)
    expect(memory.hostFull.isFull()).toBe(true)
  })
})
