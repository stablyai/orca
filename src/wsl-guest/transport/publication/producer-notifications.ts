import { prepareJsonRpcPayload } from '../wire/protocol'
import { relayFrameBytes, type RelayLink } from '../connection/relay-link'

const LOW_WATER_BYTES = 1024 * 1024

/** Best-effort notifications: a full queue refuses the frame, and capacity listeners hear when to retry. */
export class ProducerNotifications {
  private readonly capacityListeners = new Set<() => void>()
  private readonly loggedDrops = new Set<string>()
  private retainedBytes = 0

  constructor(
    private readonly link: Pick<
      RelayLink,
      'isClosed' | 'producerFrameCapacity' | 'canSendProducerFrame' | 'send'
    >
  ) {}

  onCapacity(listener: () => void): () => void {
    this.capacityListeners.add(listener)
    return () => this.capacityListeners.delete(listener)
  }

  publish(method: string, params: Record<string, unknown> | undefined, logDrop: boolean): boolean {
    const payload = prepareJsonRpcPayload({ jsonrpc: '2.0', method, params })
    const bytes = relayFrameBytes(payload)
    if (!this.link.canSendProducerFrame(bytes)) {
      if (logDrop) {
        this.logDrop(method, bytes)
      }
      return false
    }
    this.retainedBytes += bytes
    return this.link.send(payload, 'ordinary', () => {
      this.retainedBytes -= bytes
      this.notifyCapacityIfLow()
    })
  }

  /** Bytes left in one frame after this notification; negative when it cannot fit. */
  frameBudget(method: string, params: Record<string, unknown>): number {
    const payload = prepareJsonRpcPayload({ jsonrpc: '2.0', method, params })
    return this.link.producerFrameCapacity - relayFrameBytes(payload)
  }

  notifyCapacityIfLow(): void {
    if (this.link.isClosed || this.retainedBytes <= LOW_WATER_BYTES) {
      this.notifyCapacity()
    }
  }

  notifyCapacity(): void {
    for (const listener of this.capacityListeners) {
      listener()
    }
  }

  /** Lets every waiting listener see that the link is gone, then drops them. */
  dispose(): void {
    for (const listener of Array.from(this.capacityListeners)) {
      listener()
    }
    this.capacityListeners.clear()
  }

  // Log each method and reason once; queue-full retries must not suppress a later over-capacity diagnostic.
  private logDrop(method: string, bytes: number): void {
    const capacity = this.link.producerFrameCapacity
    const overCapacity = bytes > capacity
    const key = `${method}:${overCapacity ? 'over-capacity' : 'queue-full'}`
    if (this.loggedDrops.has(key)) {
      return
    }
    this.loggedDrops.add(key)
    process.stderr.write(
      overCapacity
        ? `[relay] Dropped ${method} (${bytes}B > producer frame capacity ${capacity}B)\n`
        : `[relay] Dropped ${method} (${bytes}B, producer queue full; frame capacity ${capacity}B)\n`
    )
  }
}
