import { isAgentNeedsInputAlert } from './mobile-push-alert'

export const NOTIFICATION_COOLDOWN_MS = 5000
const MAX_RECENT_NOTIFICATION_KEYS = 100

export function isNotificationCooldownActive(lastSentAt: number | undefined, now: number): boolean {
  // Two-sided so stamps reserved out of order still collapse, while a backwards clock step
  // past the window releases the key instead of holding it until the clock catches up.
  return lastSentAt !== undefined && Math.abs(now - lastSentAt) < NOTIFICATION_COOLDOWN_MS
}

function pruneRecentNotifications(recentNotifications: Map<string, number>, now: number): void {
  if (recentNotifications.size <= MAX_RECENT_NOTIFICATION_KEYS) {
    return
  }

  for (const [key, ts] of recentNotifications) {
    if (!isNotificationCooldownActive(ts, now)) {
      recentNotifications.delete(key)
    }
  }

  while (recentNotifications.size > MAX_RECENT_NOTIFICATION_KEYS) {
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

/** A workspace's phone alerts share one window, but a pane's question yields only to that pane's own alerts. */
export function reservePhoneAlertCooldown(
  recentNotifications: Map<string, number>,
  workspaceKey: string,
  alert: { attentionKey?: string; paneKey?: string; source?: string; agentState?: string },
  now: number
): boolean {
  if (alert.attentionKey || !alert.paneKey) {
    return reserveNotificationCooldown(recentNotifications, workspaceKey, now)
  }
  const paneKey = JSON.stringify([workspaceKey, alert.paneKey])
  if (isNotificationCooldownActive(recentNotifications.get(paneKey), now)) {
    return false
  }
  // A question sent inside another pane's window leaves that window as it was.
  if (
    !reserveNotificationCooldown(recentNotifications, workspaceKey, now) &&
    !isAgentNeedsInputAlert(alert.source, alert.agentState)
  ) {
    return false
  }
  return reserveNotificationCooldown(recentNotifications, paneKey, now)
}
