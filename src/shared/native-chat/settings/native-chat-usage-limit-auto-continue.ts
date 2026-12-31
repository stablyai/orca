import {
  isAutomaticSwitchingOn,
  switchProviderForAgent,
  type AutomaticSwitchPreferences
} from '../../settings/automatic-account-switching'
import type { AutomaticAccountSwitchFloors } from '../../settings/host-owned-settings'

export type NativeChatUsageLimitAutoContinueSettings = {
  /** On by default: when a chat stops on a usage limit with a known reset time, send it
   *  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE once the limit resets, unless that chat was told not to. */
  nativeChatAutoContinueAfterUsageLimit?: boolean
  /** One-shot guard for the default-on rollout: a saved false from the old default turns on once;
   *  a later explicit false sticks. */
  nativeChatAutoContinueAfterUsageLimitDefaultedOn?: boolean
}

type UsageLimitContinueSettingsInput =
  | (NativeChatUsageLimitAutoContinueSettings & AutomaticSwitchPreferences)
  | null
  | undefined

/** A chat continues by itself after a usage limit when either auto-continue or automatic switching is on. */
export function continuesAfterUsageLimit(
  settings: UsageLimitContinueSettingsInput,
  provider?: string
): boolean {
  return (
    settings?.nativeChatAutoContinueAfterUsageLimit === true ||
    isAutomaticSwitchingOn(settings, provider)
  )
}

/** Returns an updated switch-floor map lowering `provider`'s floor below `turnEndedAt` when needed. */
export function lowerSwitchFloorForCut(
  provider: string,
  settings:
    | (AutomaticSwitchPreferences & {
        automaticAccountSwitchFloors?: AutomaticAccountSwitchFloors
      })
    | undefined,
  turnEndedAt: number | undefined
): AutomaticAccountSwitchFloors | undefined {
  const switchProvider = switchProviderForAgent(provider)
  if (
    !switchProvider ||
    turnEndedAt === undefined ||
    !settings ||
    !isAutomaticSwitchingOn(settings, switchProvider)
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
