import type { Bot } from '../bot-types'

export function withExplicitVibeBotPermission(bot: Bot): Bot {
  if (bot.agent === 'mistral-vibe' && bot.permissionMode === 'auto') {
    return bot.vibeSmartApproval === true ? bot : { ...bot, vibeSmartApproval: true }
  }
  if (bot.vibeSmartApproval === undefined) {
    return bot
  }
  const { vibeSmartApproval: _previous, ...rest } = bot
  return rest
}

/** Run after the older Ask-to-default migration so these overrides keep asking. */
export function migrateLegacyVibeBotPermissions(
  bots: readonly Bot[],
  markNeedsSave: () => void
): void {
  for (const bot of bots) {
    if (
      bot.agent === 'mistral-vibe' &&
      bot.permissionMode === 'auto' &&
      bot.vibeSmartApproval !== true
    ) {
      bot.permissionMode = 'ask'
      markNeedsSave()
    }
  }
}
