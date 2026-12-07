export type NativeChatUsageLimitAutoContinueSettings = {
  /** On by default: when a chat stops on a usage limit with a known reset time, send it
   *  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE once the limit resets, unless that chat was told not to. */
  nativeChatAutoContinueAfterUsageLimit?: boolean
  /** One-shot guard for the default-on rollout: a saved false from the old default turns on once;
   *  a later explicit false sticks. */
  nativeChatAutoContinueAfterUsageLimitDefaultedOn?: boolean
}

/** A chat continues by itself after a usage limit when either auto-continue or automatic switching is on. */
export function continuesAfterUsageLimit(
  settings:
    | (Partial<NativeChatUsageLimitAutoContinueSettings> & {
        automaticAccountSwitching?: boolean
      })
    | null
    | undefined
): boolean {
  return (
    settings?.nativeChatAutoContinueAfterUsageLimit === true ||
    settings?.automaticAccountSwitching === true
  )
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
