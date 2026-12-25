import type { AvatarImageAgent } from './avatar-generation/avatar-generation-contract'

/** Settings › Bots. */
export type BotsGlobalSettings = {
  /**
   * Bots (Settings › Bots), on unless turned off. Off hides every bot surface and skips bot runs; bot folders stay on disk.
   * The first-bot card's Skip turns this off too, so Enable bots is the one switch that brings them back.
   */
  botsEnabled?: boolean
  /** Legacy preference kept optional for backwards compatibility with existing settings files. */
  skipNewHomeChatConfirm?: boolean
  /** Switching the agent in a bot's own Home Chat switches without asking, once Don't ask again was ticked. */
  skipBotAgentSwitchConfirm?: boolean
  /** Remove access (Share dialog and People panel) removes without asking, once the owner ticked Don't ask again. */
  skipRemoveAccessConfirm?: boolean
  /** A person's message to a busy bot in Orca: `steer` joins its running turn, `queue` waits for it to end. Absent means steer. */
  botFollowUps?: 'steer' | 'queue'
  /** Look around for bots whose owner never chose on or off; absent is on. */
  botLookAroundDefault?: boolean
  /** When `botLookAroundDefault` was last turned back on; stamped by the settings store. */
  botLookAroundDefaultSince?: number
  /** The agent the avatar Generate tab used last; it opens on that agent while it can still run. */
  avatarGenerationAgent?: AvatarImageAgent
  /** The description that made a bot's saved picture, by `host|bot|avatar`; shown as its caption. */
  generatedAvatarDescriptions?: Record<string, string>
}
