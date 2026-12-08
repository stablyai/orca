// The Claude account a bot is pinned to, as its owner's lists name it.
import type { Bot } from '../bot-types'
import type { GlobalSettings } from '../settings/global-settings-types'
import {
  getManagedAccountDisplayName,
  getManagedAccountInlineLabel
} from '../agent-accounts/managed-account-display-names'

/** Null when the bot follows the host selection; a removed account is named by its id. */
export type BotClaudeAccountSettings = Partial<
  Pick<GlobalSettings, 'claudeManagedAccounts' | 'managedAccountDisplayNames'>
>

export function botClaudeAccountLabel(
  bot: Pick<Bot, 'claudeAccountId'>,
  settings: BotClaudeAccountSettings
): string | null {
  const id = bot.claudeAccountId
  if (!id) {
    return null
  }
  const account = settings.claudeManagedAccounts?.find((entry) => entry.id === id)
  if (!account) {
    return `removed account ${id} (chats using it will not start)`
  }
  return getManagedAccountInlineLabel({
    email: account.email,
    displayName: getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', id)
  })
}
