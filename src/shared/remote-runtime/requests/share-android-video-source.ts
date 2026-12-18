import { MAX_CLIENT_CHANNEL_PAYLOAD_BYTES } from '../protocol/runtime-binary-channel'
import { AndroidApkUploadParams } from '../../rpc-contract/emulator/emulator-params'
import type { AndroidApkPart } from '../../emulator/android-apk-transfer'
import { sendRemoteRuntimeRequestOnSocket } from './remote-runtime-request-socket'
import { hostname } from 'node:os'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import WebSocket from 'ws'
import { subscribeRemoteRuntimeTransport } from './remote-runtime-subscription-transport'

export async function shareAndroidVideoSource(
  connection: PairedRuntimeConnection,
  streamUrl: string,
  name: string,
  signal: AbortSignal,
  ready: () => void,
  upload: (id: string, part: AndroidApkPart) => Promise<unknown>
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
  let screenDevice: string | undefined
  let reportedScreen: boolean | null | undefined
  let reportingScreen = false
  control.on('message', async (data) => {
    const message = data.toString()
    if (
      !screenDevice ||
      reportingScreen ||
      !['screen:on', 'screen:off', 'screen:unknown'].includes(message)
    ) {
      return
    }
    const screenOn = message === 'screen:unknown' ? null : message === 'screen:on'
    if (reportedScreen === screenOn) {
      return
    }
    reportingScreen = true
    try {
      const method = 'emulator.androidShareScreenState'
      const params = { device: screenDevice, screenOn }
      const ack = await (subscription?.sendRequest?.(method, params, 5000) ??
        sendRemoteRuntimeRequestOnSocket(connection, method, params, 5000))
      if (ack.ok) {
        reportedScreen = screenOn
      }
    } catch {
      // The next owner observation retries while the share is active.
    } finally {
      reportingScreen = false
    }
  })
  let activeUpload: string | undefined
  let failure: Error | undefined
  async function receive(bytes: Uint8Array) {
    const message = Buffer.from(bytes).toString()
    const parsed = JSON.parse(message)
    if (!parsed.apk) {
      if (control.readyState === WebSocket.OPEN) {
        control.send(message)
      }
      return
    }
    const { device, id, part } = AndroidApkUploadParams.parse(parsed.apk)
    const { request } = parsed.apk
    let error: string | undefined
    try {
      if (part.action === 'start') {
        await upload(id, part)
        activeUpload = id
      } else {
        if (activeUpload !== id) {
          throw new Error('APK upload expired. Drop the file again.')
        }
        await upload(id, part)
        if (part.action !== 'write') {
          activeUpload = undefined
        }
      }
    } catch (cause) {
      error = String(cause instanceof Error ? cause.message : cause).slice(0, 1024)
    }
    const params = { device, request, error }
    const ack = await (subscription?.sendRequest?.('emulator.androidApkReceipt', params, 15_000) ??
      sendRemoteRuntimeRequestOnSocket(connection, 'emulator.androidApkReceipt', params, 15_000))
    if (!ack.ok) {
      throw new Error(ack.error.message)
    }
  }
  try {
    const response = await fetch(streamUrl, { signal: stop.signal, redirect: 'error' })
    if (!response.ok || !response.body) {
      throw new Error('The device stream is unavailable.')
    }
    const accepted = Promise.withResolvers<void>()
    const wake = () => accepted.resolve()
    stop.signal.addEventListener('abort', wake, { once: true })
    subscription = await subscribeRemoteRuntimeTransport<{ id?: string; screenState?: boolean }>(
      connection,
      'emulator.shareAndroid',
      { name, apkInstall: true, ownerHost: hostname().slice(0, 253) },
      15000,
      {
        onResponse: (response) => {
          if (response.ok) {
            if (response.result?.screenState) {
              screenDevice = response.result.id
            }
            wake()
          } else {
            failure = new Error(response.error.message)
            cancel()
          }
        },
        onBinary: (bytes) => {
          void receive(bytes).catch(cancel)
        },
        onClose: cancel,
        onError: cancel
      },
      { signal: stop.signal }
    )
    // The transport may return before the hub has installed the binary receiver.
    const deadline = setTimeout(() => {
      failure = new Error('The device host did not acknowledge sharing.')
      cancel()
    }, 15_000)
    try {
      if (!stop.signal.aborted) {
        await accepted.promise
      }
      stop.signal.throwIfAborted()
    } finally {
      clearTimeout(deadline)
      stop.signal.removeEventListener('abort', wake)
    }
    ready()
    for await (const chunk of response.body) {
      for (let offset = 0; offset < chunk.length; offset += MAX_CLIENT_CHANNEL_PAYLOAD_BYTES) {
        if (
          !subscription.sendBinary(
            chunk.subarray(offset, offset + MAX_CLIENT_CHANNEL_PAYLOAD_BYTES)
          )
        ) {
          throw new Error('Device sharing connection closed.')
        }
      }
    }
  } catch (error) {
    if (failure) {
      throw failure
    }
    if (!stop.signal.aborted) {
      throw error
    }
  } finally {
    cancel()
    if (activeUpload) {
      await upload(activeUpload, { action: 'cancel' }).catch(() => {})
    }
    subscription?.close()
    control.terminate()
    signal.removeEventListener('abort', cancel)
  }
}
