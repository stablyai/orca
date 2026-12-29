import type { BotsGlobalSettings } from '../../bots-global-settings'

/** Bots steer a person's follow-up into the running turn unless the owner chose to keep queueing. */
export function botQueueFollowUps(
  settings: Pick<BotsGlobalSettings, 'botFollowUps'> | null | undefined
): boolean {
  return settings?.botFollowUps === 'queue'
}
