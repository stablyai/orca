import type { NotificationDispatchRequest } from './notification-settings-types'

/** Producer IDs can repeat on cloned hosts; each transport owns its delivered copy. */
export function notificationDeliveryId(
  producerId: string,
  executionHost?: NotificationDispatchRequest['executionHost']
): string {
  return executionHost ? JSON.stringify([executionHost, producerId]) : producerId
}

/** Unwrap a delivery id back to its producer id when scoped by `executionHost`. */
export function producerNotificationId(
  deliveryId: string | undefined,
  executionHost?: string
): string | undefined {
  if (!deliveryId || !executionHost) {
    return deliveryId
  }
  try {
    const parsed: unknown = JSON.parse(deliveryId)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed[0] === executionHost &&
      typeof parsed[1] === 'string'
    ) {
      return parsed[1]
    }
  } catch {
    // Plain producer ids are not JSON arrays.
  }
  return deliveryId
}
