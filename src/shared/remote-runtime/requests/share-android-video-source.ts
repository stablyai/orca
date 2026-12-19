import { pairedSimulatorInput, pairedSimulatorText } from '../../emulator/paired-simulator-input'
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
  upload: (id: string, part: AndroidApkPart) => Promise<unknown>,
  simulatorControlUrl?: string,
  typeSimulator?: (text: string) => Promise<void>
) {
  const url = new URL(streamUrl)
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.protocol !== 'http:' ||
    !url.pathname.endsWith(simulatorControlUrl ? '/stream.avcc' : '/stream.scrcpy')
  ) {
    throw new Error('Invalid local video source.')
  }
  if (simulatorControlUrl) {
    const controlUrl = new URL(simulatorControlUrl)
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(controlUrl.hostname) ||
      controlUrl.protocol !== 'ws:'
    ) {
      throw new Error('Invalid simulator control source.')
    }
  }
  const stop = new AbortController()
  const cancel = () => stop.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  const control = new WebSocket(
    simulatorControlUrl ??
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
  let installing: Promise<unknown> | undefined
  let startingUpload: Promise<unknown> | undefined
  let failure: Error | undefined
  let simulatorQueue = Promise.resolve()
  let pending = 0
  async function receive(bytes: Uint8Array) {
    const message = Buffer.from(bytes).toString()
    const parsed = JSON.parse(message)
    if (simulatorControlUrl) {
      stop.signal.throwIfAborted()
      if (typeSimulator && parsed.simulatorText !== undefined) {
        const { simulatorText } = pairedSimulatorText.parse(parsed)
        await typeSimulator(simulatorText)
        return
      }
      if (typeof parsed.simulatorInput !== 'string' || parsed.simulatorInput.length > 2048) {
        throw new Error('Unexpected simulator control message.')
      }
      const input = pairedSimulatorInput(Buffer.from(parsed.simulatorInput, 'base64'))
      if (control.readyState === WebSocket.OPEN) {
        control.send(input)
      }
      return
    }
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
      stop.signal.throwIfAborted()
      if (part.action === 'start') {
        if (startingUpload) {
          throw new Error('Android upload unavailable.')
        }
        startingUpload = upload(id, part)
        try {
          await startingUpload
          activeUpload = id
        } finally {
          startingUpload = undefined
        }
      } else {
        if (activeUpload !== id) {
          throw new Error('APK upload expired. Drop the file again.')
        }
        if (part.action === 'install') {
          if (installing) {
            throw new Error('An APK install is already in progress.')
          }
          installing = upload(id, part)
          try {
            await installing
          } finally {
            installing = undefined
          }
        } else {
          await upload(id, part)
        }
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
    subscription = await subscribeRemoteRuntimeTransport<{
      id?: string
      screenState?: boolean
      backend?: string
    }>(
      connection,
      'emulator.shareAndroid',
      {
        name,
        backend: simulatorControlUrl ? 'ios' : 'android',
        apkInstall: !simulatorControlUrl,
        ownerHost: hostname().slice(0, 253)
      },
      15000,
      {
        onResponse: (response) => {
          if (response.ok) {
            if (simulatorControlUrl && response.result?.backend !== 'ios') {
              failure = new Error('Update Orca on the paired server to share iOS simulators.')
              cancel()
              return
            }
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
          if (!simulatorControlUrl) {
            void receive(bytes).catch(cancel)
            return
          }
          // Keep HID frames behind committed text on the owner's simulator.
          if (pending >= 256 || bytes.length > 8192) {
            cancel()
            return
          }
          pending++
          simulatorQueue = simulatorQueue
            .then(() => receive(bytes))
            .catch(cancel)
            .finally(() => {
              pending--
            })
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
    if (!signal.aborted) {
      throw error
    }
  } finally {
    cancel()
    subscription?.close()
    control.terminate()
    await simulatorQueue
    await startingUpload?.catch(() => {})
    if (activeUpload) {
      await upload(activeUpload, { action: 'cancel' }).catch(() => {})
    }
    await installing?.catch(() => {})
    signal.removeEventListener('abort', cancel)
  }
}
