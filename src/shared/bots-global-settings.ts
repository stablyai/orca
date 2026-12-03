import type { AvatarImageAgent } from './avatar-generation/avatar-generation-contract'

/** Settings › Bots. */
export type BotsGlobalSettings = {
  /** Bots (Settings › Bots), on unless turned off. Off hides every bot surface and skips bot runs; bot folders stay on disk. */
  botsEnabled?: boolean
  /** New Home Chat starts without asking, once the owner ticked Don't ask again. */
  skipNewHomeChatConfirm?: boolean
  /** The sidebar's first-bot card stays hidden once Skip or its menu's Hide from sidebar was picked. */
  botsOnboardingCardHidden?: boolean
  /** The agent the avatar Generate tab used last; it opens on that agent while it can still run. */
  avatarGenerationAgent?: AvatarImageAgent
  /** The description that made a bot's saved picture, by `host|bot|avatar`; shown as its caption. */
  generatedAvatarDescriptions?: Record<string, string>
  /**
   * Settings › Bots: this machine's own terminal may create a bot outright with `orca bot create`,
   * without the owner pressing Create on a card. Off unless the owner turns it on; written only from
   * this window, never over RPC, so an agent cannot grant it to itself.
   */
  allowCliBotCreate?: boolean
}
