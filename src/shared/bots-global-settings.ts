import type { BotWorkChoiceDefaults } from './bots/settings/bot-work-choices'
import type { BotWorkIntro } from './bots/settings/bot-work-intro'
import type { AvatarImageAgent } from './avatar-generation/avatar-generation-contract'

/** Settings › Bots. */
/** `botCodeWork` and `botQuestions`: how every bot here works, unless it has its own answer. */
export type BotsGlobalSettings = BotWorkChoiceDefaults & {
  /** What the owner was told of the two choices above; absent until this computer decides. */
  botWorkIntro?: BotWorkIntro
  /**
   * Bots (Settings › Bots), on unless turned off. Off hides every bot surface and skips bot runs; bot folders stay on disk.
   * The first-bot card's Skip turns this off too, so Enable bots is the one switch that brings them back.
   */
  botsEnabled?: boolean
  /** Host-qualified Bot keys hidden by default in both Agent Dashboard views. */
  experimentalAgentDashboardHiddenBotKeys?: string[]
  /** Legacy preference kept optional for backwards compatibility with existing settings files. */
  skipNewHomeChatConfirm?: boolean
  /** Switching the agent in a bot's own Home Chat switches without asking, once Don't ask again was ticked. */
  skipBotAgentSwitchConfirm?: boolean
  /** Remove access (Share dialog and People panel) removes without asking, once the owner ticked Don't ask again. */
  skipRemoveAccessConfirm?: boolean
  /** A person's message to a busy bot in Orca: `steer` joins its running turn, `queue` waits for it to end. Absent means steer. */
  botFollowUps?: 'steer' | 'queue'
  /** The agent the avatar Generate tab used last; it opens on that agent while it can still run. */
  avatarGenerationAgent?: AvatarImageAgent
  /** The description that made a bot's saved picture, by `host|bot|avatar`; shown as its caption. */
  generatedAvatarDescriptions?: Record<string, string>
}

export function dashboardBotHiddenUpdate(
  settings: BotsGlobalSettings,
  key: string,
  hidden: boolean
): BotsGlobalSettings | null {
  const current = settings.experimentalAgentDashboardHiddenBotKeys ?? []
  if (current.includes(key) === hidden) {
    return null
  }
  return {
    experimentalAgentDashboardHiddenBotKeys: hidden
      ? [...current, key]
      : current.filter((entry) => entry !== key)
  }
}
