import type { McpAppDelivery } from './mcp-app-host-types'

const DELIVERY_TIMEOUT_MS = 5_000

export function createMcpAppDeliveries(limit: number) {
  let nextDelivery = 0
  const deliveries = new Map<
    number,
    { finish: McpAppDelivery; dispatched: boolean; probing: boolean }
  >()
  return {
    dispose() {
      for (const { finish } of deliveries.values()) {
        finish(false)
      }
    },
    dispatched(id: number) {
      const delivery = deliveries.get(id)
      if (delivery) {
        delivery.dispatched = true
      }
    },
    confirm(probe: number) {
      const delivery = deliveries.get(-probe - 1)
      if (delivery?.probing) {
        delivery.finish(delivery.dispatched)
      }
    },
    probe(port: MessagePort, id: number) {
      // The window marker follows earlier cancellations. Its port probe follows dispatch.
      const delivery = deliveries.get(id)
      if (delivery && !delivery.probing) {
        // Each admitted reply owns one probe outside the ordinary message budget.
        delivery.probing = true
        port.postMessage({ alive: -id - 1 })
      }
    },
    post(port: MessagePort | undefined, message: unknown, notify?: McpAppDelivery) {
      const origin = window.location.origin
      if (!notify) {
        port?.postMessage({ message, origin })
        return
      }
      if (!port || deliveries.size >= limit) {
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
