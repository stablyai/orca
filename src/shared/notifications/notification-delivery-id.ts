import type { NotificationDispatchRequest } from './notification-settings-types'

/** Producer IDs can repeat on cloned hosts; each transport owns its delivered copy. */
export function notificationDeliveryId(
  producerId: string,
  executionHost?: NotificationDispatchRequest['executionHost']
): string {
  return executionHost ? JSON.stringify([executionHost, producerId]) : producerId
}

/** True for delivery IDs already wrapped for a remote execution host (`["runtime:<env>", id]`). */
export function isForwardedNotificationDeliveryId(notificationId: string): boolean {
  if (!notificationId.startsWith('["runtime:')) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(notificationId)
    return (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      parsed[0].startsWith('runtime:') &&
      typeof parsed[1] === 'string'
    )
  } catch {
    return false
  }
}
