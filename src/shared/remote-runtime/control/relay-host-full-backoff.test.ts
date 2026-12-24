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

function refusedAs(...dialed: ('invite' | 'resume')[]) {
  const { memory } = dialMemory()
  dialed.forEach((kind) => memory.noteDialFailed(full(), kind))
  return memory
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

  it('reads as full, and says so, from the second refusal of a kept credential; the first already waits', () => {
    expect(relayRefusedForRoom(full())).toBe(true)
    const { hostFull } = refusedAs('resume')
    expect([hostFull.isFull(), hostFull.remainingMs()]).toEqual([false, 5 * SECOND])
    expect(hostFull.error().message).toBe(
      'Could not connect to that computer. Orca will try again.'
    )
    const twice = refusedAs('resume', 'resume').hostFull
    expect(twice.isFull()).toBe(true)
    expect(twice.error().message).toBe(
      'That computer already has as many connections as it can take. Orca will try again.'
    )
  })

  it('never reads as full by a refused invite, which can mean another try is under way', () => {
    const { hostFull } = refusedAs('invite', 'invite', 'invite')
    expect([hostFull.isFull(), hostFull.remainingMs()]).toEqual([false, 20 * SECOND])
    expect(refusedAs('invite', 'resume').hostFull.isFull()).toBe(false)
  })

  it('is dialed after twice the last wait, up to five minutes, a quarter either way', () => {
    expect(waits(0.5, 8)).toEqual([5, 10, 20, 40, 80, 160, 300, 300])
    expect(waits(0, 8)).toEqual([3.75, 7.5, 15, 30, 60, 120, 225, 225])
    expect(waits(1, 8)).toEqual([6.25, 12.5, 25, 50, 100, 200, 375, 375])
  })

  it.each([
    ['goes offline', new RelayOuterError(4404, true, 'relay connection rejected')],
    [
      'meets trouble of the relay’s own',
      new RelayOuterError(4429, true, 'relay temporarily unavailable')
    ],
    ['can’t be reached', new Error('socket failed')]
  ])('no longer reads as full once a dial %s', (_name, error) => {
    const memory = refusedAs('resume', 'resume')
    expect(memory.hostFull.isFull()).toBe(true)
    memory.noteDialFailed(error)
    expect(memory.hostFull.isFull()).toBe(false)
    expect(memory.hostFull.remainingMs()).toBe(0)
  })

  it('is dialed when the user asks, 2 s after the last refusal at the earliest, and waits longer next', () => {
    const { clock, memory } = dialMemory()
    memory.noteDialFailed(full())
    clock.now = 3 * SECOND
    memory.hostFull.lift()
    expect(memory.hostFull.remainingMs()).toBe(0)
    memory.noteDialFailed(full())
    clock.now += 500
    memory.hostFull.lift()
    memory.hostFull.lift()
    expect(memory.hostFull.remainingMs()).toBe(1.5 * SECOND)
    clock.now += 1.5 * SECOND
    memory.noteDialFailed(full())
    expect(memory.hostFull.remainingMs()).toBe(20 * SECOND)
  })

  it('that Orca Cloud calls off no longer reads as full, and is dialed no sooner or more often', () => {
    const { clock, memory } = dialMemory()
    memory.noteDialFailed(full())
    clock.now = 5 * SECOND
    memory.noteDialFailed(full())
    memory.hostFull.unlabel()
    expect([memory.hostFull.isFull(), memory.hostFull.remainingMs()]).toEqual([false, 10 * SECOND])
    clock.now = 15 * SECOND
    memory.noteDialFailed(full())
    expect(memory.hostFull.remainingMs()).toBe(20 * SECOND)
  })
})
