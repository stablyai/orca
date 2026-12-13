import type { AvatarImageAgent } from './avatar-generation/avatar-generation-contract'
import type { BotItemInitialScrollPosition } from './bots/bot-item-scroll-position'

/** Settings › Bots. */
export type BotsGlobalSettings = {
  /**
   * Bots (Settings › Bots), on unless turned off. Off hides every bot surface and skips bot runs; bot folders stay on disk.
   * The first-bot card's Skip turns this off too, so Enable bots is the one switch that brings them back.
   */
  botsEnabled?: boolean
  /** Legacy preference kept optional for backwards compatibility with existing settings files. */
  skipNewHomeChatConfirm?: boolean
  /** Remove access (Share dialog and People panel) removes without asking, once the owner ticked Don't ask again. */
  skipRemoveAccessConfirm?: boolean
  /** Where a bot item's Activity opens: at the bottom (default) or right after the owner's last reply. */
  botItemInitialScrollPosition?: BotItemInitialScrollPosition
  /** The agent the avatar Generate tab used last; it opens on that agent while it can still run. */
  avatarGenerationAgent?: AvatarImageAgent
  /** The description that made a bot's saved picture, by `host|bot|avatar`; shown as its caption. */
  generatedAvatarDescriptions?: Record<string, string>
}
