import { isDocumentPushChannel } from './backend-document-ipc'
import type { BackendPort } from './backend-port-rpc-core'
import type { BackendDocumentBinding } from './backend-service-constants'

export type BackendStreamFrame = { t: 'pty' | 'tp' | 'push'; c: string; p?: unknown }
type Direction = 'toBackend' | 'toRenderer'

const channels = {
  toBackend: new Set([
    'pty:write',
    'pty:noteUserInput',
    'pty:resize',
    'pty:claimViewport',
    'pty:reportGeometry',
    'pty:signal',
    'pty:clearBuffer',
    'pty:resetInputModes',
    'pty:ackColdRestore',
    'pty:hiddenOutputRestoreApplied',
    'pty:ackData',
    'pty:deliveryResyncResponse',
    'pty:rendererDispatcherReady',
    'pty:setActiveRendererPty',
    'pty:setRendererPtyVisible',
    'pty:prioritizeRestore',
    'pty:setHiddenRendererPty',
    'pty:setPtyDeliveryInterest',
    'pty:serializeBuffer:response',
    'terminalPreview:ack',
    'terminalPreview:unsubscribe'
  ]),
  toRenderer: new Set([
    'pty:data',
    'pty:replay',
    'pty:modelRestoreNeeded',
    'pty:hiddenOutputActivity',
    'pty:sideEffect',
    'pty:exit',
    'pty:spawned',
    'pty:detached',
    'pty:heldInputRefused',
    'pty:serializeBuffer:request',
    'pty:clearBuffer:request',
    'pty:resetInputModes:request',
    'pty:requestDeliveryResync',
    'pty:writeUnavailable',
    'terminalPreview:data'
  ])
}
const directMethods = new Set([
  'pty:writeAccepted',
  'pty:evaluateDraftHook',
  'pty:reportRendererDeliveryState',
  'pty:kill',
  'pty:killFenced',
  'pty:sleepAdmitted',
  'terminalPreview:connect',
  'terminalPreview:input',
  'terminalPreview:fit'
])

export function allowsTerminalChannel(binding: BackendDocumentBinding, channel: string): boolean {
  return (
    (binding.role === 'main' && binding.trust === 'full') ||
    (binding.role === 'popout' &&
      binding.trust === 'companion' &&
      channel.startsWith('terminalPreview:'))
  )
}

export function isDirectMethod(method: string): boolean {
  return directMethods.has(method)
}

function validFrame(value: object, direction: Direction): value is BackendStreamFrame {
  if (
    Array.isArray(value) ||
    !('t' in value) ||
    !('c' in value) ||
    typeof value.c !== 'string' ||
    value.c.length > 64 ||
    (value.t === 'push'
      ? direction !== 'toRenderer' ||
        !isDocumentPushChannel(value.c) ||
        !('p' in value) ||
        !Array.isArray(value.p)
      : !channels[direction].has(value.c) ||
        value.t !== (value.c.startsWith('pty:') ? 'pty' : 'tp'))
  ) {
    return false
  }
  for (const key in value) {
    if (key !== 't' && key !== 'c' && key !== 'p') {
      return false
    }
  }
  return true
}

/** One listener preserves port order. Tagged traffic never enters the RPC parser or credit pool. */
export function demuxBackendPort(
  port: BackendPort,
  incoming: Direction,
  receive: (frame: BackendStreamFrame) => boolean,
  reject: () => void
): BackendPort & { sendStream(frame: BackendStreamFrame): boolean } {
  return {
    postMessage: (message) => port.postMessage(message),
    onClose: (listener) => port.onClose(listener),
    close: () => port.close(),
    onMessage: (listener) =>
      port.onMessage((message) => {
        if (message && typeof message === 'object' && 't' in message) {
          if (!validFrame(message, incoming) || !receive(message)) {
            reject()
          }
          return
        }
        listener(message)
      }),
    sendStream(frame) {
      if (!validFrame(frame, incoming === 'toBackend' ? 'toRenderer' : 'toBackend')) {
        return false
      }
      port.postMessage(frame)
      return true
    }
  }
}
