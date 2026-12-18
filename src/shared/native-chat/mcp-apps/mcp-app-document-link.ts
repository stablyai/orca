import { MCP_APP_DOCUMENT_HANDSHAKE } from './native-chat-mcp-app-document'

import type { McpAppDelivery } from './mcp-app-host-types'

import { createMcpAppDeliveries } from './mcp-app-document-deliveries'

const HANDSHAKE_TIMEOUT_MS = 5_000
const MAX_UNCONFIRMED_MESSAGES = 256

type AnchorClick = { id: number; pending: number; opened: boolean; fallback?: string }

export type McpAppDocumentLink = {
  post: (message: unknown, notify?: McpAppDelivery) => void
  openingGesture: () => number | undefined
  confirmGesture: (id: number) => Promise<boolean>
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
  const deliveries = createMcpAppDeliveries(MAX_UNCONFIRMED_MESSAGES)
  const anchors = new Map<number, AnchorClick>()
  let latestGesture: number | undefined
  let activeClick: number | undefined
  let cancellationProbes = 0
  let admitted: number | undefined
  let confirmation: { probe: number; finish: (gesture?: unknown) => void } | undefined
  const unconfirmed = new Map<
    number,
    { data: unknown; click?: AnchorClick; cancellation: boolean; gesture?: number }
  >()

  // Recheck on the private port after URL resolution, independently of window message ordering.
  function confirmGesture(id: number): Promise<boolean> {
    const current = port
    if (!current || id !== latestGesture) {
      return Promise.resolve(false)
    }
    confirmation?.finish()
    const probe = nextProbe++
    return new Promise((resolve) => {
      const finish = (gesture?: unknown) => {
        clearTimeout(timeout)
        confirmation = undefined
        resolve(!disposed && latestGesture === id && gesture === id)
      }
      const timeout = setTimeout(finish, 1000)
      confirmation = { probe, finish }
      current.postMessage({ alive: probe })
    })
  }

  const dispose = (): void => {
    disposed = true
    confirmation?.finish()
    clearTimeout(handshakeTimer)
    window.removeEventListener('message', receive)
    frame.removeEventListener('load', onLoad)
    if (port) {
      port.onmessage = null
      port.close()
      port = undefined
    }
    deliveries.dispose()
    anchors.clear()
    unconfirmed.clear()
  }
  const stop = (reason: 'missing' | 'navigated'): void => {
    dispose()
    onStop(reason)
  }
  function tryFallback(click: AnchorClick): void {
    if (!disposed && !click.pending && !click.opened && click.fallback) {
      probeDocument({ reader: click.fallback, proof, gesture: click.id }, undefined, click.id)
    }
  }
  function probeDocument(data: unknown, click?: AnchorClick, gesture?: number): void {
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
    unconfirmed.set(nextProbe, { data, click, cancellation, gesture })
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
          deliveries.dispatched(answer.delivered)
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
          deliveries.confirm(probe)
          return
        }
        const age =
          'at' in answer && typeof answer.at === 'number'
            ? performance.timeOrigin + performance.now() - answer.at
            : Number.NaN
        const reported = 'gesture' in answer && age >= 0 && age < 1000 ? answer.gesture : undefined
        if (confirmation?.probe === probe) {
          confirmation.finish(reported)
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
        const { click, gesture } = message
        // Only the initiating gesture can authorize this synchronous delivery.
        const dispatch = (track?: (opening: Promise<void>) => void) => {
          admitted = gesture === latestGesture && gesture === reported ? gesture : undefined
          try {
            deliver(message.data, track)
          } finally {
            admitted = undefined
          }
        }
        if (!click) {
          const data = message.data
          if (
            typeof data === 'object' &&
            data &&
            'reader' in data &&
            'gesture' in data &&
            (data.gesture !== latestGesture || reported !== data.gesture)
          ) {
            return
          }
          dispatch()
          return
        }
        // Admission is synchronous. A refused request never starts an open.
        let opening: Promise<void> | undefined
        dispatch((attempt) => {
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
        deliveries.probe(port, data.delivery)
        return
      }
      if ('method' in data && data.method === 'ui/open-link') {
        probeDocument(
          data,
          activeClick === undefined ? undefined : anchors.get(activeClick),
          activeClick ?? latestGesture
        )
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
    openingGesture: () => admitted,
    confirmGesture,
    connected: () => port !== undefined,
    post: (message, notify) => deliveries.post(port, message, notify)
  }
}
