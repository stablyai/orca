import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from './agent-hook-server'

it('requires live WSL approval for the actual Polytoken event and never replays unproved identities', async () => {
  const endpointDir = await mkdtemp(join(tmpdir(), 'orca-profile-'))
  const profile = 'a'.repeat(64)
  const paneKey = 'tab_1:11111111-1111-4111-8111-000000000001'
  const event = {
    paneKey,
    launchToken: 'launch',
    env: 'remote',
    version: '1',
    payload: { event: 'session_start', session_id: '0a78mj-stock' }
  }
  const sessions: (string | undefined)[] = []
  let allowed = true
  const server = new RelayAgentHookServer({
    endpointDir,
    allowPolytokenProfile: async (id, identity) =>
      allowed &&
      id === profile &&
      identity?.paneKey === paneKey &&
      identity.launchToken === 'launch',
    forward: (message) => sessions.push(message.providerSession?.id)
  })
  try {
    const receivedAt = Date.parse('2026-01-01T00:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'], now: receivedAt })
    await mkdir(join(endpointDir, 'spool'))
    await writeFile(
      join(endpointDir, 'spool', 'pane.jsonl'),
      `${JSON.stringify({ ...event, source: 'polytoken', receivedAt })}\n`
    )
    await server.start()
    expect(server.replayCachedPayloadsForPanes()).toBe(0)
    const { port, token } = server.getCoordinates()
    const post = async (id: string, launchToken = 'launch') => {
      const response = await fetch(`http://127.0.0.1:${port}/hook/polytoken`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Orca-Agent-Hook-Token': token,
          'X-Orca-Polytoken-Profile': id
        },
        body: JSON.stringify({ ...event, launchToken })
      })
      return response.status
    }
    expect(await post('')).toBe(403)
    expect(await post('b'.repeat(64))).toBe(403)
    expect(await post(profile, 'stale')).toBe(403)
    expect(sessions).toEqual([])
    expect(await post(profile)).toBe(204)
    allowed = false
    expect(await post(profile)).toBe(403)
    expect(server.replayCachedPayloadsForPanes()).toBe(0)
    expect(sessions).toEqual(['0a78mj-stock'])
  } finally {
    vi.useRealTimers()
    server.stop()
    await rm(endpointDir, { recursive: true, force: true })
  }
})
