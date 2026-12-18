import { describe, expect, it } from 'vitest'
import { RelayDirectorHttpError, resolveRelayEndpoint } from './relay-director-resolve'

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
  it('uses a door answer that names the door itself', async () => {
    const r = route(null, () => answer(DOOR))
    expect(await resolve(r.fetchImpl)).toEqual({ ...relay, assignmentEpoch: 4 })
    expect(r.asked).toEqual([DIRECTOR, DOOR])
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

  it('honours the door rate limit pause (429 Retry-After)', async () => {
    const limited = await resolve(
      route(null, () => new Response(null, { status: 429, headers: { 'retry-after': '10' } }))
        .fetchImpl
    ).catch((error: unknown) => error)
    expect(limited).toBeInstanceOf(RelayDirectorHttpError)
    expect(limited).toMatchObject({ status: 429, retryAfterMs: 10_000 })
  })
})
