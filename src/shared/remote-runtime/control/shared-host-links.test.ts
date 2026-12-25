// How the shares of one computer dial it between them, with their own links stood in.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import type { RelayClientPlatform } from '../relay/client/relay-client-platform'
import type { SharedHostLinkEntry } from '../relay/client/shared-host-relay-link'
import { RelayOuterError } from '../relay/client/relay-e2ee-link'
import type {
  AuthenticatedRuntimeChannelEvents,
  AuthenticatedRuntimeChannelOpener
} from './remote-runtime-authenticated-channel'
import {
  classifyRelayChannelError,
  RelayRuntimeDialMemory
} from './remote-runtime-relay-dial-memory'
import { SharedHostLinks } from './shared-host-links'

const SECOND = 1_000
const NO_ROOM = new RelayOuterError(4429, true, 'relay connection rejected')

const RESUME: SharedHostLinkEntry = {
  resume: { token: 't', hash: 'h', version: 1, relay: { cellUrl: 'cell', relayHostId: 'host' } }
}

function computerWithShares(names: readonly string[], on = true, invited: readonly string[] = []) {
  const clock = { now: 0 }
  const dials: {
    share: string
    events: AuthenticatedRuntimeChannelEvents
    end: (error: RelayOuterError) => void
    /** Signs in, on a host that says it takes lanes. */
    letIn: () => void
  }[] = []
  const reopened: string[] = []
  // Half of the jitter's range: each wait is exactly its nominal length.
  const random = () => 0.5
  const links = new SharedHostLinks({ on: () => on, now: () => clock.now, random })
  const closed: string[] = []
  const shares = names.map((share) => {
    const connection: PairedRuntimeConnection = {
      endpoint: 'orca-relay:test',
      hostPublicKeyB64: 'host-key',
      pairedDeviceId: share,
      credential: { kind: 'device-key', deviceId: share, sign: async () => new Uint8Array(64) }
    }
    const member = links.member({
      connection,
      relayHostId: 'host',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no lane opens here, so no platform call is made.
      platform: {} as RelayClientPlatform,
      entry: () => (invited.includes(share) ? {} : RESUME),
      noteDialFailed: (error) => memory.noteDialFailed(error),
      reopen: () => void reopened.push(share)
    })
    const memory = new RelayRuntimeDialMemory(() => clock.now, random, member.full)
    // As the share's own Relay link keeps its memory.
    const own: AuthenticatedRuntimeChannelOpener = (events) => {
      if (memory.hostFull.remainingMs() > 0) {
        return { ok: false, error: memory.hostFull.error() }
      }
      const sent: string[] = []
      dials.push({
        share,
        events,
        letIn: () => {
          events.onAuthenticated()
          const { id } = JSON.parse(sent.at(-1)!)
          const result = { capabilities: ['relay.link-lanes.v1'] }
          events.onText(JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'r' } }))
        },
        end: (error) => {
          memory.noteDialFailed(error, invited.includes(share) ? 'invite' : 'resume')
          const { clientError, close } = classifyRelayChannelError(error)
          events.onClosed(clientError, 'socket_close', close)
        }
      })
      return {
        ok: true,
        channel: {
          state: () => 'connecting',
          sendText: (text) => sent.push(text) > 0,
          sendBinary: () => true,
          close: () => {}
        }
      }
    }
    const open = () =>
      member.opener(
        own,
        []
      )({
        onTransportOpen: () => {},
        onAuthenticating: () => {},
        onAuthenticated: () => {},
        onText: () => {},
        onBinary: () => {},
        onAnswer: () => {},
        onClosed: (_error, _reason, close) => void closed.push(`${share} ${close?.code}`)
      })
    return { memory, open, leave: member.leave }
  })
  return { clock, dials, shares, closed, reopened }
}

describe('the shares of one computer', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('dials a full computer once for all of them, however many ask, on one growing wait', () => {
    const { clock, dials, shares, closed } = computerWithShares(['a', 'b', 'c'])
    const waits: number[] = []
    for (let refusal = 0; refusal < 6; refusal += 1) {
      const before = dials.length
      shares.forEach((share) => share.open())
      expect(dials.length).toBe(before + 1)
      dials.at(-1)!.end(NO_ROOM)
      const wait = shares[1]!.memory.hostFull.remainingMs()
      waits.push(wait / SECOND)
      clock.now += wait - 1
      expect(shares.map((share) => share.open().ok)).toEqual([false, false, false])
      clock.now += 1
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160])
    expect(closed.slice(0, 3).toSorted()).toEqual(['a 4429', 'b 4429', 'c 4429'])
    expect(shares.map(({ memory }) => memory.hostFull.isFull())).toEqual([true, true, true])

    // Away now: that ends the wait for all of them.
    shares.forEach((share) => share.open())
    dials.at(-1)!.end(new RelayOuterError(4404, true))
    expect(shares.map(({ memory }) => memory.hostFull.isFull())).toEqual([false, false, false])
  })

  it('keeps the wait they have together, and its growth, when a list read says it is off', () => {
    const { clock, dials, shares } = computerWithShares(['a', 'b', 'c'])
    const refused = () => {
      shares.forEach((share) => share.open())
      dials.at(-1)!.end(NO_ROOM)
    }
    refused()
    clock.now += 5 * SECOND
    refused()
    expect(shares.map(({ memory }) => memory.hostFull.isFull())).toEqual([true, true, true])
    shares.forEach(({ memory }) => memory.hostFull.unlabel())
    expect(shares.map(({ memory }) => memory.hostFull.isFull())).toEqual([false, false, false])
    expect(shares.map(({ memory }) => memory.hostFull.remainingMs())).toEqual(
      Array(3).fill(10 * SECOND)
    )
    clock.now += 10 * SECOND
    refused()
    expect(dials).toHaveLength(3)
    expect(shares[2]!.memory.hostFull.remainingMs()).toBe(20 * SECOND)
  })

  it('has the idle ones reopen when their link is up, but not one that must dial first', async () => {
    const { dials, shares, reopened } = computerWithShares(['a', 'b', 'new'], true, ['new'])
    shares.forEach((share) => share.open())
    dials[0]!.end(new RelayOuterError(4404, true))
    shares[0]!.open()
    dials[1]!.letIn()
    await vi.waitFor(() => expect(reopened).toEqual(['b']))
    expect(dials).toHaveLength(2)
  })

  it('forgets one whose connection closed for good while it waited', async () => {
    const { dials, shares, reopened } = computerWithShares(['a', 'b', 'gone'])
    shares.forEach((share) => share.open())
    dials[0]!.end(new RelayOuterError(4404, true))
    shares[2]!.leave()
    shares[0]!.open()
    dials[1]!.letIn()
    await vi.waitFor(() => expect(reopened).toEqual(['b']))
  })

  it('passes the turn to dial for a credential on once that connection has closed, or after 5 s', async () => {
    vi.useFakeTimers()
    const names = ['a', 'new-1', 'new-2', 'new-3']
    const { dials, shares } = computerWithShares(names, true, names.slice(1))
    const dialed = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      return dials.map(({ share }) => share)
    }
    const opened = shares.map((share) => share.open())
    const stop = (index: number) => {
      const opening = opened[index]!
      expect(opening.ok).toBe(true)
      return opening.ok && opening.channel.close()
    }
    dials[0]!.letIn()
    expect(await dialed(0)).toEqual(['a', 'new-1'])
    stop(1)
    expect(await dialed(1_000)).toEqual(['a', 'new-1'])
    dials[1]!.events.onReleased?.()
    expect(await dialed(0)).toEqual(['a', 'new-1', 'new-2'])
    // This one's never closes.
    stop(2)
    expect(await dialed(4_999)).toHaveLength(3)
    expect(await dialed(1)).toEqual(['a', 'new-1', 'new-2', 'new-3'])
  })

  it('one that fails on hearing the link is gone leaves the others theirs', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { dials, shares, closed } = computerWithShares(['a', 'b', 'c'])
    shares.forEach((share) => share.open())
    vi.spyOn(shares[1]!.memory, 'noteDialFailed').mockImplementation(() => {
      throw new Error('listener failed')
    })
    dials[0]!.end(new RelayOuterError(4404, true))
    expect(closed).toEqual(['c 4404', 'a 4404'])
  })

  it.each([
    ['holds the others’ next dials too when the computer is offline', '', 0],
    ['holds none when it was there but slow to answer', 'attach-timeout', 1]
  ])('%s', (_name, reason, dialedAtOnce) => {
    const { dials, shares } = computerWithShares(['a', 'b'])
    shares.forEach((share) => share.open())
    dials[0]!.end(new RelayOuterError(4404, false, reason))
    let dialed = 0
    const cancel = shares[1]!.memory.afterHold(() => void (dialed += 1))
    expect(dialed).toBe(dialedAtOnce)
    cancel()
  })

  it('a refused invite holds back only its own share: the next one dials', () => {
    const { dials, shares, closed } = computerWithShares(['new', 'b'], true, ['new'])
    shares.forEach((share) => share.open())
    dials[0]!.end(NO_ROOM)
    expect(closed).toEqual(['new 4429'])
    expect(dials.map(({ share }) => share)).toEqual(['new', 'b'])
    expect(shares.map(({ memory }) => memory.hostFull.remainingMs())).toEqual([5 * SECOND, 0])
  })

  it('takes 4401 for one share’s credential only from Relay’s hello, else for the link’s end', () => {
    const refused = computerWithShares(['a', 'b'])
    refused.shares.forEach((share) => share.open())
    refused.dials[0]!.end(new RelayOuterError(4401, true))
    expect(refused.closed).toEqual(['a 4401'])
    expect(refused.dials.map(({ share }) => share)).toEqual(['a', 'b'])

    const late = computerWithShares(['a', 'b'])
    late.shares.forEach((share) => share.open())
    late.dials[0]!.end(new RelayOuterError(4401, false))
    expect(late.closed.toSorted()).toEqual(['a 4401', 'b 4401'])
    expect(late.dials.map(({ share }) => share)).toEqual(['a'])
  })

  it('dials for each share, each with its own wait, while the switch is off', () => {
    const { dials, shares } = computerWithShares(['a', 'b'], false)
    shares.forEach((share) => share.open())
    expect(dials.map(({ share }) => share)).toEqual(['a', 'b'])
    dials[0]!.end(NO_ROOM)
    expect(shares.map(({ memory }) => memory.hostFull.remainingMs())).toEqual([5 * SECOND, 0])
  })
})
