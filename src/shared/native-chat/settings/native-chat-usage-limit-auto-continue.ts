import {
  workspacePinnedAccount,
  type WorktreeAccountPinSettings
} from '../../worktree-account-pin-settings'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchFloors
} from '../../settings/host-owned-settings'

export type NativeChatUsageLimitAutoContinueSettings = {
  /** On by default: when a chat stops on a usage limit with a known reset time, send it
   *  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE once the limit resets, unless that chat was told not to. */
  nativeChatAutoContinueAfterUsageLimit?: boolean
  /** One-shot guard for the default-on rollout: a saved false from the old default turns on once;
   *  a later explicit false sticks. */
  nativeChatAutoContinueAfterUsageLimitDefaultedOn?: boolean
}

type UsageLimitContinueSettingsInput =
  | (Partial<NativeChatUsageLimitAutoContinueSettings> & {
      automaticAccountSwitching?: boolean
    } & WorktreeAccountPinSettings)
  | null
  | undefined

export type UsageLimitContinueChat = {
  provider: string
  location: { workspaceId: string; wslDistro: string | null }
}

/** A chat continues by itself after a usage limit when either auto-continue or automatic switching is on;
 *  a chat in a workspace pinned to its own account (#9496) always waits for that account's reset. */
export function continuesAfterUsageLimit(
  settings: UsageLimitContinueSettingsInput,
  chat?: UsageLimitContinueChat
): boolean {
  return (
    settings?.nativeChatAutoContinueAfterUsageLimit === true ||
    settings?.automaticAccountSwitching === true ||
    (!!settings &&
      !!chat &&
      workspacePinnedAccount(settings, chat.provider, chat.location) !== undefined)
  )
}

/** Returns an updated switch-floor map lowering `provider`'s floor below `turnEndedAt` when needed. */
export function lowerSwitchFloorForCut(
  provider: string,
  settings:
    | {
        automaticAccountSwitching?: boolean
        automaticAccountSwitchFloors?: AutomaticAccountSwitchFloors
      }
    | undefined,
  turnEndedAt: number | undefined
): AutomaticAccountSwitchFloors | undefined {
  // OpenCode 2 chats share OpenCode's saved profiles.
  const key = provider === 'opencode2' ? 'opencode' : provider
  const switchProvider = AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.find((p) => p === key)
  if (
    !switchProvider ||
    turnEndedAt === undefined ||
    settings?.automaticAccountSwitching !== true
  ) {
    return undefined
  }
  const floor = settings.automaticAccountSwitchFloors?.[switchProvider]
  if (floor === undefined || floor < turnEndedAt) {
    return undefined
  }
  return {
    ...settings.automaticAccountSwitchFloors,
    [switchProvider]: Math.max(0, turnEndedAt - 1)
  }
}

/** Profiles saved before the default flipped hold the old default as false, which is not an
 *  opt-out; it turns on once, and the stamp keeps every later choice. */
export function normalizeUsageLimitAutoContinueDefaultOn(
  settings: Partial<NativeChatUsageLimitAutoContinueSettings> | undefined
): Required<NativeChatUsageLimitAutoContinueSettings> {
  return {
    nativeChatAutoContinueAfterUsageLimit:
      settings?.nativeChatAutoContinueAfterUsageLimitDefaultedOn === true
        ? settings.nativeChatAutoContinueAfterUsageLimit !== false
        : true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true
  }
}
