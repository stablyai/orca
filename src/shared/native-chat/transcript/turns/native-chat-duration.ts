import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'

/** Format turn time without exposing an ever-growing raw seconds count. */
export function formatNativeChatDuration(
  seconds: number,
  t: CopyTranslate = englishTranslate
): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (totalSeconds < 60) {
    return t('components.native-chat.duration.seconds', '{{seconds}}s', { seconds: totalSeconds })
  }
  const minutes = Math.floor(totalSeconds / 60)
  const remainingSeconds = totalSeconds % 60
  if (minutes < 60) {
    return t('components.native-chat.duration.minutesSeconds', '{{minutes}}m {{seconds}}s', {
      minutes,
      seconds: remainingSeconds
    })
  }
  const hours = Math.floor(minutes / 60)
  return t(
    'components.native-chat.duration.hoursMinutesSeconds',
    '{{hours}}h {{minutes}}m {{seconds}}s',
    { hours, minutes: minutes % 60, seconds: remainingSeconds }
  )
}
