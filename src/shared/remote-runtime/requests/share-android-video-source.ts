import { hostname } from 'node:os'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import WebSocket from 'ws'
import { subscribeRemoteRuntimeTransport } from './remote-runtime-subscription-transport'

export async function shareAndroidVideoSource(
  connection: PairedRuntimeConnection,
  streamUrl: string,
  name: string,
  signal: AbortSignal,
  ready: () => void
) {
  const url = new URL(streamUrl)
  if (
    url.hostname !== '127.0.0.1' ||
    url.protocol !== 'http:' ||
    !url.pathname.endsWith('/stream.scrcpy')
  ) {
    throw new Error('Invalid local video source.')
  }
  const stop = new AbortController()
  const cancel = () => stop.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  const control = new WebSocket(
    streamUrl.replace(/^http:/, 'ws:').replace('/stream.scrcpy', '/control.scrcpy')
  )
  control.on('error', cancel)
  control.on('close', cancel)
  let subscription: Awaited<ReturnType<typeof subscribeRemoteRuntimeTransport>> | undefined
  try {
    subscription = await subscribeRemoteRuntimeTransport(
      connection,
      'emulator.shareAndroid',
      { name, ownerHost: hostname().slice(0, 253) },
      15000,
      {
        onResponse: (response) => {
          if (response.ok) {
            ready()
          } else {
            cancel()
          }
        },
        onBinary: (bytes) => {
          if (control.readyState === WebSocket.OPEN) {
            control.send(Buffer.from(bytes).toString())
          }
        },
        onClose: cancel,
        onError: cancel
      },
      { signal: stop.signal }
    )
    const response = await fetch(streamUrl, { signal: stop.signal, redirect: 'error' })
    if (!response.ok || !response.body) {
      throw new Error('The device stream is unavailable.')
    }
    for await (const chunk of response.body) {
      if (!subscription.sendBinary(chunk)) {
        throw new Error('Device sharing connection closed.')
      }
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      throw error
    }
  } finally {
    cancel()
    subscription?.close()
    control.terminate()
    signal.removeEventListener('abort', cancel)
  }
}
