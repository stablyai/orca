import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SHARED_CONTROL_APP_HEARTBEAT_INTERVAL_MS,
  SHARED_CONTROL_APP_HEARTBEAT_TIMEOUT_MS,
  SHARED_CONTROL_APP_HEARTBEAT_WAKE_RECENT_ANSWER_MS,
  SharedControlAppHeartbeat
} from './remote-runtime-shared-control-app-heartbeat'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { remoteOutcomesEventSchemas } from '../../telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import type { AuthenticatedRuntimeChannelEvents } from './remote-runtime-authenticated-channel'

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

const okReply = (id: string): RuntimeRpcResponse<unknown> => ({
  id,
  ok: true,
  result: {},
  _meta: { runtimeId: 'rt-1' }
})

const timeoutError = (): Error & { code: string } =>
  Object.assign(new Error('timeout'), { code: 'runtime_timeout' })

describe('SharedControlAppHeartbeat wake probes', () => {
  let clock = 100_000

  beforeEach(() => {
    clock = 100_000
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date']
    })
    vi.setSystemTime(clock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('probeNow uses the 30s timeout, retires silent sockets in 30s, and keeps busy hosts that reply at 25s', async () => {
    const timeouts: number[] = []
    const wakeOutcomes: ('ok' | 'unresponsive')[] = []
    let settleProbe: {
      resolve: (value: RuntimeRpcResponse<unknown>) => void
      reject: (error: unknown) => void
    } | null = null
    const onUnresponsive = vi.fn()
    const heartbeat = new SharedControlAppHeartbeat(
      { onWakeProbeResult: (result) => wakeOutcomes.push(result) },
      {
        probe: (timeoutMs) => {
          timeouts.push(timeoutMs)
          return new Promise<RuntimeRpcResponse<unknown>>((resolve, reject) => {
            settleProbe = { resolve, reject }
          })
        },
        isCurrent: () => true,
        shouldProbe: () => true,
        onUnresponsive,
        onRecovered: vi.fn(),
        now: () => clock
      }
    )

    heartbeat.start(1)
    // Busy host answers a wake probe at 25s -> must NOT be dropped.
    clock += SHARED_CONTROL_APP_HEARTBEAT_WAKE_RECENT_ANSWER_MS
    heartbeat.probeNow()
    await flushMicrotasks()
    expect(timeouts).toEqual([SHARED_CONTROL_APP_HEARTBEAT_TIMEOUT_MS])
    expect(timeouts[0]).toBe(30_000)

    clock += 25_000
    settleProbe!.resolve(okReply('p1'))
    await flushMicrotasks()
    expect(onUnresponsive).not.toHaveBeenCalled()
    expect(wakeOutcomes).toEqual(['ok'])

    // Silent socket after another wake -> probe starts immediately and retires in 30s, not 60s.
    clock += 5_000
    heartbeat.probeNow()
    await flushMicrotasks()
    expect(timeouts).toEqual([30_000, 30_000])

    clock += 30_000
    settleProbe!.reject(timeoutError())
    await flushMicrotasks()
    expect(onUnresponsive).toHaveBeenCalledTimes(1)
    expect(onUnresponsive).toHaveBeenCalledWith(1)
    expect(wakeOutcomes).toEqual(['ok', 'unresponsive'])

    heartbeat.stop()
  })

  it.each([300_000, -3_600_000])(
    'probes silent sockets on the first tick after a %i ms clock jump',
    async (jump) => {
      const timeouts: number[] = []
      const wakeOutcomes: ('ok' | 'unresponsive')[] = []
      const pending: {
        resolve: (value: RuntimeRpcResponse<unknown>) => void
        reject: (error: unknown) => void
      }[] = []
      const onUnresponsive = vi.fn()
      const heartbeat = new SharedControlAppHeartbeat(
        { onWakeProbeResult: (result) => wakeOutcomes.push(result) },
        {
          probe: (timeoutMs) => {
            timeouts.push(timeoutMs)
            return new Promise<RuntimeRpcResponse<unknown>>((resolve, reject) =>
              pending.push({ resolve, reject })
            )
          },
          isCurrent: () => true,
          shouldProbe: () => true,
          onUnresponsive,
          onRecovered: vi.fn(),
          now: () => clock
        }
      )

      heartbeat.start(2)
      clock += jump
      vi.advanceTimersByTime(SHARED_CONTROL_APP_HEARTBEAT_INTERVAL_MS)
      await flushMicrotasks()
      expect(timeouts).toEqual([30_000])

      // Retires in 30s on timeout, not 60s.
      clock += 30_000
      pending[0].reject(timeoutError())
      await flushMicrotasks()
      expect(onUnresponsive).toHaveBeenCalledTimes(1)
      expect(onUnresponsive).toHaveBeenCalledWith(2)
      expect(wakeOutcomes).toEqual(['unresponsive'])

      // A normal tick right after with a fresh answer does not re-trigger a wake probe.
      heartbeat.noteAnswer()
      clock += SHARED_CONTROL_APP_HEARTBEAT_INTERVAL_MS - 1
      vi.advanceTimersByTime(SHARED_CONTROL_APP_HEARTBEAT_INTERVAL_MS)
      await flushMicrotasks()
      expect(timeouts).toEqual([30_000])

      heartbeat.stop()
    }
  )

  it('skips wake probes when answered within 3s or when shouldProbe returns false', async () => {
    const probe = vi.fn(async () => okReply('p'))
    let allowed = true
    const heartbeat = new SharedControlAppHeartbeat(
      {},
      {
        probe,
        isCurrent: () => true,
        shouldProbe: () => allowed,
        onUnresponsive: vi.fn(),
        onRecovered: vi.fn(),
        now: () => clock
      }
    )

    heartbeat.start(1)
    clock += SHARED_CONTROL_APP_HEARTBEAT_WAKE_RECENT_ANSWER_MS - 1
    heartbeat.probeNow()
    await flushMicrotasks()
    expect(probe).not.toHaveBeenCalled()

    allowed = false
    clock += 10_000
    heartbeat.probeNow()
    await flushMicrotasks()
    expect(probe).not.toHaveBeenCalled()

    heartbeat.stop()
  })

  it('sends heartbeat status.get with idlePassive: true on RemoteRuntimeSharedControlConnection', async () => {
    const pairedConnection: PairedRuntimeConnection = {
      endpoint: 'ws://127.0.0.1:1',
      hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      credential: { kind: 'token', deviceToken: 'tok' }
    }
    const sentFrames: unknown[] = []
    let channelEvents: AuthenticatedRuntimeChannelEvents | null = null
    const connection = new RemoteRuntimeSharedControlConnection(pairedConnection, {
      appHeartbeat: {},
      openChannel: () => (events) => {
        channelEvents = events
        return {
          ok: true,
          channel: {
            state: () => 'open',
            sendText: (plaintext) => {
              sentFrames.push(JSON.parse(plaintext))
              return true
            },
            sendBinary: () => true,
            close: () => {}
          }
        }
      }
    })

    // Trigger channel open via reconnectNow() and transition through authenticated -> ready.
    connection.reconnectNow()
    await flushMicrotasks()
    channelEvents!.onTransportOpen()
    channelEvents!.onAuthenticated()
    await flushMicrotasks()

    vi.advanceTimersByTime(SHARED_CONTROL_APP_HEARTBEAT_WAKE_RECENT_ANSWER_MS + 50)
    connection.probeNow()
    await flushMicrotasks()
    expect(sentFrames).toHaveLength(1)
    expect(sentFrames[0]).toMatchObject({
      method: 'status.get',
      params: { probe: true },
      idlePassive: true
    })
    connection.close()
  })

  it('registers wake probe telemetry keys on remote_outcomes_daily as main-only host keys', () => {
    const daily = remoteOutcomesEventSchemas.remote_outcomes_daily.safeParse({
      usage_day: '2026-12-27',
      shared_control_wake_probe_ok: 3,
      shared_control_wake_probe_unresponsive: 1
    })
    expect(daily.success).toBe(true)
    const renderer = remoteOutcomesEventSchemas.remote_outcome_observed.safeParse({
      key: 'shared_control_wake_probe_ok'
    })
    expect(renderer.success).toBe(false)
  })
})
