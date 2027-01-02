import { beforeEach, describe, expect, it } from 'vitest'
import { clearRelayDirectorFailuresForTests, resolveRelayEndpoint } from './relay-director-resolve'

const DIRECTOR = 'https://director.example.test'
const DOOR = 'https://door.example.test'
const relay = {
  v: 1,
  directorUrl: DIRECTOR,
  cellUrl: DOOR,
  assignmentEpoch: 3,
  relayHostId: 'AbCdEfGhIjKlMnOp',
  e2eeFraming: 2
} as const

// The director: unreachable (null) or a status; the door: the given answer.
function route(director: Response | null, door: () => Response) {
  const asked: string[] = []
  const fetchImpl = async (url: string): Promise<Response> => {
    const origin = new URL(url).origin
    asked.push(origin)
    if (origin === DIRECTOR) {
      if (!director) {
        throw new TypeError('Network request failed')
      }
      return director
    }
    return door()
  }
  return { fetchImpl, asked }
}
const answer = (cellUrl: string) =>
  Response.json({ v: 1, cellUrl, assignmentEpoch: 4, leaseExpiresAt: 1 })
const resolve = (fetchImpl: (url: string) => Promise<Response>) =>
  resolveRelayEndpoint({ relay, resumeToken: 'R'.repeat(43), fetchImpl })

describe('resolveRelayEndpoint front-door fallback', () => {
  beforeEach(() => {
    clearRelayDirectorFailuresForTests()
  })

  it('never asks the door after a director status', async () => {
    for (const status of [401, 503]) {
      const r = route(new Response(null, { status }), () => answer(DOOR))
      await expect(resolve(r.fetchImpl)).rejects.toMatchObject({ status })
      expect(r.asked).toEqual([DIRECTOR])
    }
  })

  it('a door answer naming another origin, or a door 401, keeps the director network error', async () => {
    await expect(
      resolve(route(null, () => answer('https://elsewhere.example.test')).fetchImpl)
    ).rejects.toThrow('Network request failed')
    await expect(
      resolve(route(null, () => new Response(null, { status: 401 })).fetchImpl)
    ).rejects.toBeInstanceOf(TypeError)
  })
})

describe('resolveRelayEndpoint recent director failure', () => {
  beforeEach(() => {
    clearRelayDirectorFailuresForTests()
  })

  const resolveAt = (fetchImpl: (url: string) => Promise<Response>, at: number) =>
    resolveRelayEndpoint({ relay, resumeToken: 'R'.repeat(43), fetchImpl, now: () => at })

  it('asks the last cell front door first within 60s of an unanswered director', async () => {
    const first = route(null, () => answer(DOOR))
    await resolveAt(first.fetchImpl, 1_000)
    expect(first.asked).toEqual([DIRECTOR, DOOR])

    const second = route(null, () => answer(DOOR))
    await expect(resolveAt(second.fetchImpl, 60_999)).resolves.toMatchObject({ cellUrl: DOOR })
    expect(second.asked).toEqual([DOOR])
  })

  it('asks the director again once 60s have passed', async () => {
    await resolveAt(route(null, () => answer(DOOR)).fetchImpl, 1_000)

    const later = route(null, () => answer(DOOR))
    await resolveAt(later.fetchImpl, 61_000)
    expect(later.asked).toEqual([DIRECTOR, DOOR])
  })

  it('forgets the failure after the director answers', async () => {
    await resolveAt(route(null, () => answer(DOOR)).fetchImpl, 1_000)

    const recovered = route(answer(DOOR), () => new Response(null, { status: 401 }))
    await resolveAt(recovered.fetchImpl, 2_000)
    expect(recovered.asked).toEqual([DOOR, DIRECTOR])

    const next = route(null, () => answer(DOOR))
    await resolveAt(next.fetchImpl, 3_000)
    expect(next.asked).toEqual([DIRECTOR, DOOR])
  })

  it('keeps the director error and the remembered failure when the front door refuses', async () => {
    await resolveAt(route(null, () => answer(DOOR)).fetchImpl, 1_000)

    const refused = route(null, () => new Response(null, { status: 401 }))
    await expect(resolveAt(refused.fetchImpl, 2_000)).rejects.toBeInstanceOf(TypeError)
    expect(refused.asked).toEqual([DOOR, DIRECTOR])

    const again = route(null, () => answer(DOOR))
    await expect(resolveAt(again.fetchImpl, 3_000)).resolves.toMatchObject({ cellUrl: DOOR })
    expect(again.asked).toEqual([DOOR])
  })

  it('honours a front door pause it got before the director failed, without asking the door twice', async () => {
    await resolveAt(route(null, () => answer(DOOR)).fetchImpl, 1_000)

    const paused = route(
      null,
      () => new Response(null, { status: 429, headers: { 'retry-after': '60' } })
    )
    await expect(resolveAt(paused.fetchImpl, 2_000)).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 60_000
    })
    expect(paused.asked).toEqual([DOOR, DIRECTOR])
  })

  it('remembers a failure per director and host, not across hosts', async () => {
    await resolveAt(route(null, () => answer(DOOR)).fetchImpl, 1_000)

    const otherHost = route(null, () => answer(DOOR))
    await resolveRelayEndpoint({
      relay: { ...relay, relayHostId: 'QrStUvWxYz012345' },
      resumeToken: 'R'.repeat(43),
      fetchImpl: otherHost.fetchImpl,
      now: () => 2_000
    })
    expect(otherHost.asked).toEqual([DIRECTOR, DOOR])
  })
})
