import { SSH_TERMINAL_INPUT } from './backend-ssh-ipc-channels'
import { isDocumentPushChannel } from './backend-document-ipc'
import type { BackendPort } from './backend-port-rpc-core'
import type { BackendDocumentBinding } from './backend-service-constants'

export type BackendStreamFrame = {
  t: 'ssh' | 'pty' | 'tp' | 'push' | 'runtime' | 'receipt' | 'server' | 'speech'
  c: string
  p?: unknown
  bytes?: number
}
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
    'terminalPreview:serverFrame',
    'terminalPreview:serverClose',
    'terminalPreview:ack',
    'terminalPreview:unsubscribe'
  ]),
  toRenderer: new Set([
    'pty:data',
    'pty:inputSettled',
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
    'terminalPreview:serverEvent',
    'terminalPreview:data'
  ])
}
const directMethods = new Set([
  'runtimeEnvironments:subscribe',
  'runtimeEnvironments:sendSubscriptionBinary',
  'pty:writeAccepted',
  'pty:evaluateDraftHook',
  'pty:reportRendererDeliveryState',
  'pty:kill',
  'pty:killFenced',
  'pty:sleepAdmitted',
  'terminalPreview:serverOpen',
  'terminalPreview:connect',
  'terminalPreview:input',
  'terminalPreview:fit'
])

export function allowsTerminalChannel(binding: BackendDocumentBinding, channel: string): boolean {
  return (
    (binding.role === 'main' && binding.trust === 'full') ||
    (binding.role === 'popout' &&
      binding.trust === 'companion' &&
      (channel.startsWith('terminalPreview:') || channel === 'runtime:received'))
  )
}

export function isDirectMethod(method: string): boolean {
  return directMethods.has(method)
}

function validSpeechStream(channel: string, args: unknown): boolean {
  if (!Array.isArray(args) || args.length !== 3) {
    return false
  }
  if (channel === 'speech:audioBehind') {
    return (
      typeof args[0] === 'string' && typeof args[1] === 'string' && Number.isSafeInteger(args[2])
    )
  }
  return (
    channel === 'speech:feedAudio' &&
    args[0] instanceof Uint8Array &&
    args[0].buffer.byteLength <= 8 * 1024 * 1024 &&
    args[0].byteLength % 4 === 0 &&
    args[0].byteOffset % 4 === 0 &&
    args[1] === 16000 &&
    typeof args[2] === 'string'
  )
}

function validFrame(value: object, direction: Direction): value is BackendStreamFrame {
  if (
    Array.isArray(value) ||
    !('t' in value) ||
    !('c' in value) ||
    typeof value.c !== 'string' ||
    value.c.length > 64 ||
    ('bytes' in value &&
      (direction !== 'toRenderer' ||
        typeof value.bytes !== 'number' ||
        !Number.isSafeInteger(value.bytes) ||
        value.bytes <= 0))
  ) {
    return false
  }
  for (const key in value) {
    if (key !== 't' && key !== 'c' && key !== 'p' && key !== 'bytes') {
      return false
    }
  }
  switch (value.t) {
    case 'ssh':
      return (
        direction === 'toBackend' && 'p' in value && SSH_TERMINAL_INPUT.some((c) => c === value.c)
      )
    case 'speech':
      return direction === 'toBackend' && 'p' in value && validSpeechStream(value.c, value.p)
    case 'server':
      return (
        'p' in value &&
        (direction === 'toRenderer'
          ? value.c === 'runtimeEnvironments:subscriptionEvent'
          : value.c === 'runtimeEnvironments:subscriptionBinary' ||
            value.c === 'runtimeEnvironments:unsubscribe')
      )
    case 'receipt':
      return (
        direction === 'toBackend' &&
        value.c === 'runtime:received' &&
        'p' in value &&
        typeof value.p === 'number' &&
        Number.isSafeInteger(value.p)
      )
    case 'runtime':
      return direction === 'toRenderer' && value.c.startsWith('desktop-') && 'p' in value
    case 'push':
      return (
        direction === 'toRenderer' &&
        isDocumentPushChannel(value.c) &&
        'p' in value &&
        Array.isArray(value.p)
      )
    default:
      return (
        channels[direction].has(value.c) && value.t === (value.c.startsWith('pty:') ? 'pty' : 'tp')
      )
  }
}

/** One listener preserves port order. Tagged traffic never enters the RPC parser or credit pool. */
export function demuxBackendPort(
  port: BackendPort,
  incoming: Direction,
  receive: (frame: BackendStreamFrame) => boolean,
  reject: () => void
): BackendPort & { sendStream(frame: BackendStreamFrame): boolean } {
  return {
    postMessage: (message, transfer) => port.postMessage(message, transfer),
    onClose: (listener) => port.onClose(listener),
    close: () => port.close(),
    onMessage: (listener) =>
      port.onMessage((message, ports) => {
        if (message && typeof message === 'object' && 't' in message) {
          if (ports?.length) {
            for (const port of ports) {
              port.close()
            }
            reject()
            return
          }
          if (!validFrame(message, incoming) || !receive(message)) {
            reject()
          }
          return
        }
        listener(message, ports)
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
