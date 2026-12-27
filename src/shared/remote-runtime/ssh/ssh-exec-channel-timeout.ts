export const EXEC_CHANNEL_TIMEOUT_CHOICES = [30, 45, 60, 90, 120, 180, 300] as const
export const DEFAULT_EXEC_CHANNEL_TIMEOUT_SECONDS = EXEC_CHANNEL_TIMEOUT_CHOICES[0]

/** Keep the default implicit so existing targets need no migration. */
export function sshExecChannelTimeoutOverride(value: unknown): number | undefined {
  return EXEC_CHANNEL_TIMEOUT_CHOICES.find(
    (seconds) => seconds === value && seconds !== DEFAULT_EXEC_CHANNEL_TIMEOUT_SECONDS
  )
}
