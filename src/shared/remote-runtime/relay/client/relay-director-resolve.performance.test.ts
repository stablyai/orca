// Guards #103469: a director that never answered must not cost every recovery attempt another resolve.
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

describe('resolveRelayEndpoint director resolve requests', () => {
  beforeEach(() => {
    clearRelayDirectorFailuresForTests()
  })

  it('asks the director once per 60s, not on every recovery attempt', async () => {
    const asked: string[] = []
    for (const at of [1_000, 2_000, 3_000, 4_000]) {
      const r = route(null, () => answer(DOOR))
      await resolveRelayEndpoint({
        relay,
        resumeToken: 'R'.repeat(43),
        fetchImpl: r.fetchImpl,
        now: () => at
      })
      asked.push(...r.asked)
    }
    expect(asked).toEqual([DIRECTOR, DOOR, DOOR, DOOR, DOOR])
  })
})
