import type { JsonRpcMessage } from '../wire/protocol'
import type { RelayClientSinkOptions, RelayClientWrite } from '../writer/dispatcher-writer-sink'
import { InboundRequests, type MethodHandler } from '../connection/inbound-requests'
import { OutboundRequests } from '../connection/outbound-requests'
import { RelayLink } from '../connection/relay-link'
import { ProducerNotifications } from './producer-notifications'

// The host is the only client: it owns this process's stdio.
const HOST_CLIENT_ID = 1

/** JSON-RPC between a WSL guest script and its Windows host over one framed byte stream. */
export class RelayDispatcher {
  private readonly link: RelayLink
  private readonly inbound: InboundRequests
  private readonly outbound: OutboundRequests
  private readonly producer: ProducerNotifications
  private readonly disposeListeners = new Set<() => void>()
  private disposed = false

  constructor(write: RelayClientWrite, sinkOptions?: RelayClientSinkOptions) {
    this.link = new RelayLink(write, sinkOptions, {
      onMessage: (message) => this.route(message),
      onCapacity: () => this.producer.notifyCapacityIfLow(),
      onBroken: () => this.producer.notifyCapacity()
    })
    this.inbound = new InboundRequests(this.link)
    this.outbound = new OutboundRequests(this.link)
    this.producer = new ProducerNotifications(this.link)
  }

  onRequest(method: string, handler: MethodHandler): void {
    this.inbound.handle(method, handler)
  }

  onDisposed(listener: () => void): () => void {
    this.disposeListeners.add(listener)
    return () => this.disposeListeners.delete(listener)
  }

  onLegacyPtyCapacity(listener: () => void): () => void {
    return this.producer.onCapacity(listener)
  }

  feed(data: Buffer): void {
    if (!this.disposed) {
      this.link.feed(data)
    }
  }

  writePrimaryBytes(data: Buffer): boolean {
    return this.link.sendUnframed(data)
  }

  requestPrimary(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number }
  ): Promise<unknown> {
    return this.outbound.send(method, params, options?.timeoutMs)
  }

  activeClientIds(): number[] {
    return this.link.isClosed ? [] : [HOST_CLIENT_ID]
  }

  // Use the producer lane for best-effort frames; rejection drops them without closing the client.
  publishProducerNotification(
    clientId: number,
    method: string,
    params?: Record<string, unknown>,
    // Let self-recovering callers suppress drop logs when they will split and deliver the full batch.
    options?: { logDrop?: boolean }
  ): boolean {
    if (!this.isActiveClient(clientId)) {
      return false
    }
    return this.producer.publish(method, params, options?.logDrop !== false)
  }

  // Keep signed headroom so budget >= 0 remains an exact fits check.
  producerEnvelopeBudget(
    method: string,
    params: Record<string, unknown>,
    clientId?: number
  ): number {
    if (clientId !== undefined && !this.isActiveClient(clientId)) {
      // A closed target has no capacity; infinity would wrongly pass admission before publication drops the frame.
      return Number.MIN_SAFE_INTEGER
    }
    return this.link.isClosed ? Number.MAX_SAFE_INTEGER : this.producer.frameBudget(method, params)
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.link.stopKeepalive()
    this.outbound.rejectAll('Relay dispatcher disposed')
    this.link.close(new Error('Relay dispatcher disposed'))
    this.producer.dispose()
    for (const listener of Array.from(this.disposeListeners)) {
      listener()
    }
    this.disposeListeners.clear()
  }

  private isActiveClient(clientId: number): boolean {
    return clientId === HOST_CLIENT_ID && !this.link.isClosed
  }

  private route(message: JsonRpcMessage): void {
    if ('id' in message && 'method' in message) {
      void this.inbound.answer(message)
    } else if ('id' in message && ('result' in message || 'error' in message)) {
      this.outbound.settle(message)
    } else if ('method' in message && !('id' in message) && message.method === 'rpc.cancel') {
      this.inbound.cancel(message.params?.id)
    }
  }
}
