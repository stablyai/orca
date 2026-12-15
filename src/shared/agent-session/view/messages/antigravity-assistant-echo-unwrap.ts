import { SYSTEM_MESSAGE_OPEN } from './antigravity-task-notice-parser'
import { unwrapAntigravityTaskNoticeEcho } from './antigravity-task-notice-unwrap'
import { unwrapAntigravityWakeupEcho } from './antigravity-wakeup-echo-unwrap'

/** Unwraps echoed Antigravity wakeup envelopes and `<SYSTEM_MESSAGE>` notices in raw text. */
export function unwrapAntigravityAssistantEchoText(text: string): string | null | undefined {
  const wakeup = unwrapAntigravityWakeupEcho(text)
  if (wakeup === null) {
    return null
  }
  if (wakeup === undefined) {
    return unwrapAntigravityTaskNoticeEcho(text)
  }
  if (!wakeup.includes(SYSTEM_MESSAGE_OPEN)) {
    return wakeup
  }
  const cleaned = unwrapAntigravityTaskNoticeEcho(wakeup)
  return cleaned === undefined ? wakeup : cleaned
}
