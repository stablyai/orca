import { isAgentNeedsInputAlert } from './mobile-push-alert'

export const NOTIFICATION_COOLDOWN_MS = 5000
const MAX_RECENT_NOTIFICATION_KEYS = 50

export function isNotificationCooldownActive(lastSentAt: number | undefined, now: number): boolean {
  // Two-sided so stamps reserved out of order still collapse, while a backwards clock step
  // past the window releases the key instead of holding it until the clock catches up.
  return lastSentAt !== undefined && Math.abs(now - lastSentAt) < NOTIFICATION_COOLDOWN_MS
}

function pruneRecentNotifications(
  recentNotifications: Map<string, number>,
  now: number,
  limit = MAX_RECENT_NOTIFICATION_KEYS
): void {
  if (recentNotifications.size <= limit) {
    return
  }

  for (const [key, ts] of recentNotifications) {
    if (!isNotificationCooldownActive(ts, now)) {
      recentNotifications.delete(key)
    }
  }

  while (recentNotifications.size > limit) {
    const oldest = recentNotifications.keys().next()
    if (oldest.done) {
      break
    }
    recentNotifications.delete(oldest.value)
  }
}

export function reserveNotificationCooldown(
  recentNotifications: Map<string, number>,
  dedupeKey: string,
  now: number
): boolean {
  if (isNotificationCooldownActive(recentNotifications.get(dedupeKey), now)) {
    return false
  }
  recentNotifications.delete(dedupeKey)
  recentNotifications.set(dedupeKey, now)
  pruneRecentNotifications(recentNotifications, now)
  return true
}

export function releaseNotificationCooldown(
  recentNotifications: Map<string, number>,
  dedupeKey: string | null,
  reservedAt: number
): void {
  if (dedupeKey !== null && recentNotifications.get(dedupeKey) === reservedAt) {
    recentNotifications.delete(dedupeKey)
  }
}

type PhoneAlert = { attentionKey?: string; paneKey?: string; source?: string; agentState?: string }

export function phoneAlertPane(alert: PhoneAlert) {
  return alert.attentionKey || !alert.paneKey
    ? undefined
    : { key: alert.paneKey, needsInput: isAgentNeedsInputAlert(alert.source, alert.agentState) }
}

export function notificationSlotKey(scope: string, subject: string): string {
  return JSON.stringify([scope, subject])
}

/** A question may pass another pane's alert without extending the workspace's window. */
export function reservePhoneAlertCooldown(
  recent: Map<string, number>,
  workspaceKey: string,
  alert: PhoneAlert,
  now: number,
  limit = 2 * MAX_RECENT_NOTIFICATION_KEYS
): string[] | null {
  const pane = phoneAlertPane(alert)
  const key = pane && notificationSlotKey(workspaceKey, pane.key)
  const held = isNotificationCooldownActive(recent.get(workspaceKey), now)
  if ((held && !pane?.needsInput) || (key && isNotificationCooldownActive(recent.get(key), now))) {
    return null
  }

  const slots = held ? [] : [workspaceKey]
  if (key) {
    slots.push(key)
  }
  for (const slot of slots) {
    recent.delete(slot)
    recent.set(slot, now)
  }
  pruneRecentNotifications(recent, now, limit)
  return slots
}
