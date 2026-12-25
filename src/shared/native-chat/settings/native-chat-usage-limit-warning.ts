export const USAGE_LIMIT_WARNING_OFF = 0
export const USAGE_LIMIT_WARNING_PERCENT_CHOICES: readonly number[] = [
  USAGE_LIMIT_WARNING_OFF,
  20,
  10,
  5,
  3,
  2
]
export const USAGE_LIMIT_WARNING_ACTIONS = ['keep-going', 'stop'] as const
export type UsageLimitWarningAction = (typeof USAGE_LIMIT_WARNING_ACTIONS)[number]
export const DEFAULT_USAGE_LIMIT_WARNING_ACTION: UsageLimitWarningAction = 'keep-going'

export type NativeChatUsageLimitWarningSettings = {
  /** Percent of a usage limit left when chats working on it are warned; 0 (the default) never warns. */
  nativeChatUsageLimitWarningPercent?: number
  /** What a warned chat is asked to do; one asked to stop continues once the limit resets. */
  nativeChatUsageLimitWarningAction?: UsageLimitWarningAction
}
