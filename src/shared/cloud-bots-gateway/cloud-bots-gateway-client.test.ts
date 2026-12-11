import { describe, expect, it } from 'vitest'
import { APPROVAL, BOT, CONV, RUN } from '../cloud-bots/cloud-bots-wire-fixture-samples'
import { createCloudBotsGatewayClient } from './cloud-bots-gateway-client'
import { createFakeCloudBotsGateway } from './cloud-bots-gateway-fake.test-fixture'

function client(options: Parameters<typeof createFakeCloudBotsGateway>[0] = {}) {
  const gateway = createFakeCloudBotsGateway(options)
  let n = 0
  const api = createCloudBotsGatewayClient({
    baseUrl: 'https://api.orca.test/',
    token: () => 'orca_sk_test',
    orgId: 'acme',
    newRequestId: () => `req-${String(++n).padStart(6, '0')}`,
    fetch: gateway.fetch
  })
  return { api, gateway }
}

describe('cloud-bots gateway client', () => {
  it('reads bots, runs, a run, its board and Needs you through /v1/team/cloud-bots', async () => {
    const { api, gateway } = client()
    const bots = await api.call('listBots', {})
    expect(bots.ok && bots.value.bots[0]?.botId).toBe(BOT)
    expect(bots.ok && bots.features).toEqual(['board'])
    const runs = await api.call('listRuns', { botId: BOT, needsMe: true, limit: 20 })
    expect(runs.ok && runs.value.runs[0]?.runId).toBe(RUN)
    const run = await api.call('getRun', { runId: RUN })
    expect(run.ok && run.value.tasks.length).toBeGreaterThan(0)
    const board = await api.call('getBoard', { runId: RUN, after: 3, waitMs: 20_000 })
    expect(board.ok && board.value.tasks.length).toBeGreaterThan(0)
    expect((await api.call('needsYou', {})).ok).toBe(true)
    expect(gateway.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /v1/team/cloud-bots',
      `GET /v1/team/cloud-bots/runs?botId=${BOT}&needsMe=1&limit=20`,
      `GET /v1/team/cloud-bots/runs/${RUN}`,
      `GET /v1/team/cloud-bots/runs/${RUN}/board?after=3&waitMs=20000`,
      'GET /v1/team/cloud-bots/needs-you'
    ])
    expect(
      gateway.calls.every(
        (call) => call.authorization === 'Bearer orca_sk_test' && call.org === 'acme'
      )
    ).toBe(true)
  })

  it('sends each mutation with the wire version and a fresh request id', async () => {
    const { api, gateway } = client()
    expect(
      (await api.call('startConversation', { botId: BOT, text: ' Fix the flaky test ' })).ok
    ).toBe(true)
    expect((await api.call('postMessage', { conversationId: CONV, text: 'And the docs' })).ok).toBe(
      true
    )
    expect((await api.call('stopRun', { runId: RUN })).ok).toBe(true)
    expect((await api.call('cancelMerge', { runId: RUN, taskKey: 'fix-retry-test' })).ok).toBe(true)
    expect((await api.call('answerQuestion', { approvalId: APPROVAL, answer: 'Yes' })).ok).toBe(
      true
    )
    expect(gateway.calls.map((call) => call.body)).toEqual([
      { v: 1, requestId: 'req-000001', text: 'Fix the flaky test' },
      { v: 1, requestId: 'req-000002', text: 'And the docs' },
      { v: 1, requestId: 'req-000003' },
      { v: 1, requestId: 'req-000004' },
      { v: 1, requestId: 'req-000005', answer: 'Yes' }
    ])
  })

  it('refuses a bad id or empty text before any request', async () => {
    const { api, gateway } = client()
    expect(await api.call('getRun', { runId: '../lead/mcp' })).toEqual({
      ok: false,
      error: { code: 'invalid_params', status: null }
    })
    expect((await api.call('startConversation', { botId: BOT, text: '   ' })).ok).toBe(false)
    expect((await api.call('listRuns', { phase: 'bogus' })).ok).toBe(false)
    // Bodies go through the strict C1 request schemas: a requestId the wire refuses never leaves.
    expect(await api.call('stopRun', { runId: RUN }, { requestId: 'short' })).toEqual({
      ok: false,
      error: { code: 'invalid_params', status: null }
    })
    expect(gateway.calls).toEqual([])
  })

  it("reads the gateway's and the connector's refusals", async () => {
    const denied = client({ denied: true })
    expect(await denied.api.call('getRun', { runId: RUN })).toEqual({
      ok: false,
      error: { code: 'not_found', status: 404, message: 'Not found.' }
    })
    const readOnly = client({ scopes: ['bots:read'] })
    const stop = await readOnly.api.call('stopRun', { runId: RUN })
    expect(stop.ok === false && stop.error).toMatchObject({
      code: 'forbidden',
      status: 403,
      scope: 'bots:write'
    })
    const offline = client({ offline: true })
    const ask = await offline.api.call('startConversation', { botId: BOT, text: 'hi' })
    expect(ask.ok === false && ask.error).toEqual({
      code: 'unreachable',
      status: null,
      retryable: true
    })
  })

  it('keeps a reused request id when the caller retries a mutation', async () => {
    const { api, gateway } = client()
    await api.call('stopRun', { runId: RUN }, { requestId: 'retry-stop-1' })
    expect(gateway.calls[0]?.body).toEqual({ v: 1, requestId: 'retry-stop-1' })
  })
})
