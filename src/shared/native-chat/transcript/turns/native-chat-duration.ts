type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** Format turn time without exposing an ever-growing raw seconds count. */
export function formatNativeChatDuration(seconds: number, t?: Translate): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (totalSeconds < 60) {
    return t
      ? t('components.native-chat.duration.seconds', '{{seconds}}s', { seconds: totalSeconds })
      : `${totalSeconds}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const remainingSeconds = totalSeconds % 60
  if (minutes < 60) {
    return t
      ? t('components.native-chat.duration.minutesSeconds', '{{minutes}}m {{seconds}}s', {
          minutes,
          seconds: remainingSeconds
        })
      : `${minutes}m ${remainingSeconds}s`
  }
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return t
    ? t(
        'components.native-chat.duration.hoursMinutesSeconds',
        '{{hours}}h {{minutes}}m {{seconds}}s',
        { hours, minutes: remainingMinutes, seconds: remainingSeconds }
      )
    : `${hours}h ${remainingMinutes}m ${remainingSeconds}s`
}
