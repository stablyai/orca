import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { shareAndroidVideoSource } from './share-android-video-source'
import { subscribeRemoteRuntimeTransport } from './remote-runtime-subscription-transport'

vi.mock('./remote-runtime-subscription-transport')
vi.mock('ws', () => ({
  default: class extends EventEmitter {
    terminate() {}
  }
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('holds buffered video until the hub accepts the share and releases the subscription when the source ends', async () => {
  const dispatched = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  const accepted = Promise.withResolvers<void>()
  const stop = new AbortController()
  const close = vi.fn()
  const sendBinary = vi.fn(() => {
    sent.resolve()
    return true
  })
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(Uint8Array.of(1, 2, 3))))
  vi.mocked(subscribeRemoteRuntimeTransport).mockImplementation(
    async (_host, _method, _params, _timeout, callbacks) => {
      dispatched.resolve()
      void accepted.promise.then(() =>
        callbacks.onResponse({ id: 'share', ok: true, result: {}, _meta: { runtimeId: 'test' } })
      )
      return { requestId: 'share', sendBinary, close }
    }
  )
  const ready = vi.fn()
  const sharing = shareAndroidVideoSource(
    {
      endpoint: 'ws://localhost',
      hostPublicKeyB64: 'test',
      credential: { kind: 'token', deviceToken: 'test' }
    },
    'http://127.0.0.1:3210/path/stream.scrcpy',
    'phone',
    stop.signal,
    ready,
    vi.fn()
  )
  await dispatched.promise
  expect(ready).not.toHaveBeenCalled()
  expect(sendBinary).not.toHaveBeenCalled()
  accepted.resolve()
  await sent.promise
  await sharing
  expect(ready).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})
