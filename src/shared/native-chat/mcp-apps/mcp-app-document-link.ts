import { MCP_APP_DOCUMENT_HANDSHAKE } from './native-chat-mcp-app-document'

import type { McpAppDelivery } from './mcp-app-host-types'

const DELIVERY_TIMEOUT_MS = 5_000
const HANDSHAKE_TIMEOUT_MS = 5_000
const MAX_UNCONFIRMED_MESSAGES = 256

type AnchorClick = { id: number; pending: number; opened: boolean; fallback?: string }

export type McpAppDocumentLink = {
  post: (message: unknown, notify?: McpAppDelivery) => void
  /** The document has handed over its port. */
  currentGesture: () => number | undefined
  connected: () => boolean
  dispose: () => void
}

/**
 * Binds the bridge to the document the frame first loaded, not to its window, which outlives it.
 * The app's messages arrive on `window`; each is delivered only once that document confirms over
 * its private port that it is still the one running.
 */
export function attachMcpAppDocumentLink(
  frame: HTMLIFrameElement,
  proof: string,
  deliver: (data: unknown, trackOpen?: (opening: Promise<void>) => void) => void,
  onStop: (reason: 'missing' | 'navigated') => void
): McpAppDocumentLink {
  let port: MessagePort | undefined
  let disposed = false
  let loaded = false
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined
  let nextProbe = 0
  let nextDelivery = 0
  const deliveries = new Map<
    number,
    { finish: McpAppDelivery; dispatched: boolean; probing: boolean }
  >()
  const anchors = new Map<number, AnchorClick>()
  let latestGesture: number | undefined
  let activeClick: number | undefined
  let cancellationProbes = 0
  const unconfirmed = new Map<
    number,
    { data: unknown; click?: AnchorClick; cancellation: boolean }
  >()

  const dispose = (): void => {
    disposed = true
    clearTimeout(handshakeTimer)
    window.removeEventListener('message', receive)
    frame.removeEventListener('load', onLoad)
    if (port) {
      port.onmessage = null
      port.close()
      port = undefined
    }
    for (const { finish } of deliveries.values()) {
      finish(false)
    }
    anchors.clear()
    unconfirmed.clear()
  }
  const stop = (reason: 'missing' | 'navigated'): void => {
    dispose()
    onStop(reason)
  }
  function tryFallback(click: AnchorClick): void {
    if (!disposed && !click.pending && !click.opened && click.fallback) {
      probeDocument({ reader: click.fallback, proof, gesture: click.id })
    }
  }
  function probeDocument(data: unknown, click?: AnchorClick): void {
    if (!port) {
      return
    }
    const cancellation =
      typeof data === 'object' &&
      data !== null &&
      'method' in data &&
      data.method === 'notifications/cancelled'
    if (cancellation) {
      // Never confirm delivery past a dropped cancellation. Fail closed if both queues flood.
      if (cancellationProbes >= MAX_UNCONFIRMED_MESSAGES) {
        stop('missing')
        return
      }
      cancellationProbes++
    } else if (unconfirmed.size - cancellationProbes >= MAX_UNCONFIRMED_MESSAGES) {
      return
    }
    if (click) {
      click.pending++
    }
    unconfirmed.set(nextProbe, { data, click, cancellation })
    port.postMessage({ alive: nextProbe++ })
  }
  function receive(event: MessageEvent): void {
    if (disposed || event.source === null || event.source !== frame.contentWindow) {
      return
    }
    if (!port) {
      const candidate = event.ports[0]
      const data: unknown = event.data
      const handshake =
        typeof data === 'object' &&
        data !== null &&
        'orca' in data &&
        data.orca === MCP_APP_DOCUMENT_HANDSHAKE &&
        'proof' in data &&
        data.proof === proof
      if (!handshake || event.ports.length !== 1 || !candidate) {
        for (const transferred of event.ports) {
          transferred.close()
        }
        stop('missing')
        return
      }
      clearTimeout(handshakeTimer)
      port = candidate
      port.onmessage = (reply: MessageEvent) => {
        const answer: unknown = reply.data
        if (disposed || typeof answer !== 'object' || answer === null) {
          return
        }
        if ('closed' in answer && answer.closed === true) {
          stop('navigated')
          return
        }
        if ('delivered' in answer && typeof answer.delivered === 'number') {
          const delivery = deliveries.get(answer.delivered)
          if (delivery) {
            delivery.dispatched = true
          }
          return
        }
        if ('reader' in answer) {
          probeDocument(answer)
          return
        }
        const probe = 'alive' in answer ? answer.alive : undefined
        if (typeof probe !== 'number') {
          return
        }
        if (probe < 0) {
          const delivery = deliveries.get(-probe - 1)
          if (delivery?.probing) {
            delivery.finish(delivery.dispatched)
          }
          return
        }
        const message = unconfirmed.get(probe)
        if (!message) {
          return
        }
        unconfirmed.delete(probe)
        if (message.cancellation) {
          cancellationProbes--
        }
        const { click } = message
        if (!click) {
          const data = message.data
          if (
            typeof data === 'object' &&
            data &&
            'reader' in data &&
            'gesture' in data &&
            (data.gesture !== latestGesture ||
              !('gesture' in answer) ||
              answer.gesture !== data.gesture)
          ) {
            return
          }
          deliver(data)
          return
        }
        // Admission is synchronous. A refused request never starts an open.
        let opening: Promise<void> | undefined
        deliver(message.data, (attempt) => {
          opening = attempt
        })
        const settle = (opened: boolean): void => {
          click.opened ||= opened
          click.pending--
          tryFallback(click)
        }
        if (opening) {
          void opening.then(
            () => settle(true),
            () => settle(false)
          )
        } else {
          settle(false)
        }
      }
      return
    }
    // Only the bootstrap's private port can report reader input.
    const data: unknown = event.data
    if (typeof data === 'object' && data && 'reader' in data) {
      return
    }
    if (typeof data === 'object' && data) {
      if (
        'proof' in data &&
        data.proof === proof &&
        'delivery' in data &&
        typeof data.delivery === 'number'
      ) {
        // The window marker follows earlier cancellations. Its port probe follows dispatch.
        const delivery = deliveries.get(data.delivery)
        if (delivery && !delivery.probing) {
          // Each admitted reply owns one probe outside the ordinary message budget.
          delivery.probing = true
          port.postMessage({ alive: -data.delivery - 1 })
        }
        return
      }
      if ('method' in data && data.method === 'ui/open-link') {
        probeDocument(data, activeClick === undefined ? undefined : anchors.get(activeClick))
        return
      } else if (
        'proof' in data &&
        data.proof === proof &&
        'anchor' in data &&
        typeof data.anchor === 'number' &&
        'phase' in data
      ) {
        const id = data.anchor
        switch (data.phase) {
          case 'expire':
            if (latestGesture === id) {
              latestGesture = undefined
            }
            break
          case 'start':
            latestGesture = id
            anchors.set(id, { id, pending: 0, opened: false })
            activeClick = id
            break
          case 'resume':
            activeClick = anchors.has(id) ? id : undefined
            break
          case 'pause':
          case 'end':
            if (activeClick === id) {
              activeClick = undefined
            }
            if (data.phase === 'end') {
              const click = anchors.get(id)
              anchors.delete(id)
              if (click && 'url' in data && typeof data.url === 'string') {
                click.fallback = data.url
                tryFallback(click)
              }
            }
            break
        }
        return
      }
    }
    probeDocument(data)
  }
  function onLoad(): void {
    if (loaded) {
      stop(port ? 'navigated' : 'missing')
    } else if (!port) {
      // The handshake and the frame's load event arrive in either order.
      handshakeTimer = setTimeout(() => stop('missing'), HANDSHAKE_TIMEOUT_MS)
    }
    loaded = true
  }

  window.addEventListener('message', receive)
  frame.addEventListener('load', onLoad)
  return {
    dispose,
    currentGesture: () => latestGesture,
    connected: () => port !== undefined,
    post: (message, notify) => {
      const origin = window.location.origin
      if (!notify) {
        port?.postMessage({ message, origin })
        return
      }
      if (!port || deliveries.size >= MAX_UNCONFIRMED_MESSAGES) {
        notify(false)
        return
      }
      const delivery = nextDelivery++
      const finish = (received: boolean) => {
        if (deliveries.delete(delivery)) {
          clearTimeout(timeout)
          notify(received)
        }
      }
      const timeout = setTimeout(() => finish(false), DELIVERY_TIMEOUT_MS)
      deliveries.set(delivery, { finish, dispatched: false, probing: false })
      try {
        port.postMessage({ message, origin, delivery })
      } catch {
        finish(false)
      }
    }
  }
}
