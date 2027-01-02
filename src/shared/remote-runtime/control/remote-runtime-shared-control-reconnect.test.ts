import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AuthenticatedRuntimeChannel,
  AuthenticatedRuntimeChannelOpener
} from './remote-runtime-authenticated-channel'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import type { RemoteRuntimeSharedControlConnectionOptions } from './remote-runtime-shared-control-types'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'

const openChannel = vi.fn<AuthenticatedRuntimeChannelOpener>()
vi.mock('./remote-runtime-direct-authenticated-channel', () => ({
  controlChannelOpener: () => openChannel
}))

function fixture(options?: RemoteRuntimeSharedControlConnectionOptions) {
  const dials: number[] = []
  let peer: { authenticate: () => void; drop: () => void } | undefined
  openChannel.mockImplementation((events) => {
    dials.push(Date.now())
    let state: ReturnType<AuthenticatedRuntimeChannel['state']> = 'connecting'
    peer = {
      authenticate: () => {
        state = 'open'
        events.onTransportOpen()
        events.onAuthenticating()
        events.onAuthenticated()
      },
      drop: () => {
        state = 'closed'
        events.onClosed(remoteRuntimeUnavailableError('Peer closed'), 'socket_close', {
          code: 4001,
          reason: 'test outage'
        })
      }
    }
    return {
      ok: true,
      channel: {
        state: () => state,
        close: () => {
          state = 'closed'
        },
        sendBinary: () => false,
        sendText: (text) => {
          const request: { id: string } = JSON.parse(text)
          queueMicrotask(() =>
            events.onText(
              JSON.stringify({
                id: request.id,
                ok: true,
                result: 'connected',
                _meta: { runtimeId: 'host' }
              })
            )
          )
          return true
        }
      }
    }
  })
  const connection = new RemoteRuntimeSharedControlConnection(
    {
      endpoint: 'ws://127.0.0.1:9',
      hostPublicKeyB64: 'test',
      credential: { kind: 'token', deviceToken: 'test' }
    },
    options
  )
  return {
    connection,
    dials,
    request: (signal?: AbortSignal) =>
      connection.request('test.read', null, 60_000, undefined, signal),
    authenticate: () => peer!.authenticate(),
    drop: () => peer!.drop()
  }
}

describe('shared-control reconnect ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('joins the scheduled redial across failed attempts, then restarts the ladder after stable recovery', async () => {
    const subject = fixture()
    try {
      const first = subject.request()
      await vi.advanceTimersByTimeAsync(0)
      expect(subject.dials).toEqual([0])
      subject.authenticate()
      await expect(first).resolves.toMatchObject({ ok: true })

      subject.drop()
      await vi.advanceTimersByTimeAsync(10)
      const waiting = subject.request().catch((error: unknown) => error)
      const abort = new AbortController()
      const cancelled = subject.request(abort.signal).catch((error: unknown) => error)
      abort.abort()
      expect(await cancelled).toMatchObject({ name: 'AbortError' })

      await vi.advanceTimersByTimeAsync(239)
      expect(subject.dials).toEqual([0])
      await vi.advanceTimersByTimeAsync(1)
      expect(subject.dials).toEqual([0, 250])
      await vi.advanceTimersByTimeAsync(4)
      subject.drop()
      expect(await waiting).toMatchObject({ code: 'remote_runtime_unavailable' })

      await vi.advanceTimersByTimeAsync(10)
      const recovery = subject.request()
      void recovery.catch(() => {})
      await vi.advanceTimersByTimeAsync(489)
      expect(subject.dials).toEqual([0, 250])
      await vi.advanceTimersByTimeAsync(1)
      expect(subject.dials).toEqual([0, 250, 754])
      subject.authenticate()
      await expect(recovery).resolves.toMatchObject({ ok: true })

      await vi.advanceTimersByTimeAsync(30_000)
      subject.drop()
      await vi.advanceTimersByTimeAsync(249)
      expect(subject.dials).toEqual([0, 250, 754])
      await vi.advanceTimersByTimeAsync(1)
      expect(subject.dials).toEqual([0, 250, 754, 31_004])
    } finally {
      subject.connection.close()
    }
  })

  it('keeps the scheduled retry if its only waiter aborts during open preparation', async () => {
    let sleepCheck = Promise.resolve<() => boolean>(() => false)
    const subject = fixture({ prepareSleepCheck: () => sleepCheck })
    try {
      const first = subject.request()
      await vi.advanceTimersByTimeAsync(0)
      subject.authenticate()
      await first
      subject.drop()
      await vi.advanceTimersByTimeAsync(0)

      const abort = new AbortController()
      const pending = subject.request(abort.signal).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(249)
      const held = Promise.withResolvers<() => boolean>()
      sleepCheck = held.promise
      await vi.advanceTimersByTimeAsync(1)
      abort.abort()
      expect(await pending).toMatchObject({ name: 'AbortError' })
      held.resolve(() => false)
      await vi.advanceTimersByTimeAsync(0)

      expect(subject.dials).toEqual([0, 250])
    } finally {
      subject.connection.close()
    }
  })

  it.each(['retryNow', 'reconnectNow'] as const)(
    'lets explicit %s advance the scheduled dial',
    async (retry) => {
      const subject = fixture()
      try {
        const first = subject.request()
        await vi.advanceTimersByTimeAsync(0)
        subject.authenticate()
        await first
        subject.drop()
        await vi.advanceTimersByTimeAsync(10)

        subject.connection[retry]()
        await vi.advanceTimersByTimeAsync(0)
        expect(subject.dials).toEqual([0, 10])
        subject.authenticate()
        await vi.advanceTimersByTimeAsync(240)
        expect(subject.dials).toEqual([0, 10])
      } finally {
        subject.connection.close()
      }
    }
  )
})
