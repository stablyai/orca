import type { NativeChatAgentProfile } from '../commands/native-chat-agent-profiles'
import {
  LEADING_SLASH_TRIGGER,
  MID_PROMPT_SLASH_TRIGGER,
  matchSkillSigil
} from './native-chat-picker-triggers'

/** Whether an edit leaves the caret in the dismissed `/` or `$` token, so its menu stays closed. */
export function editKeepsTriggerDismissed(
  previous: string,
  next: string,
  caret: number,
  triggerKey: string,
  profile: NativeChatAgentProfile | null
): boolean {
  return (
    !editReplacesTriggerToken(previous, next, triggerKey) &&
    composerTriggerKey(next.slice(0, caret), profile) === triggerKey
  )
}

// Keyed by position, not by an open menu: without an agent menu a `/` word opens only on a prompt name.
function composerTriggerKey(before: string, profile: NativeChatAgentProfile | null): string | null {
  if (LEADING_SLASH_TRIGGER.test(before)) {
    return '/:0'
  }
  const sigilQuery = profile?.skillPrefix === '$' ? matchSkillSigil(before) : null
  const query = sigilQuery ?? before.match(MID_PROMPT_SLASH_TRIGGER)?.[1]
  return query === undefined
    ? null
    : `${sigilQuery !== null ? '$' : '/'}:${before.length - query.length - 1}`
}

/** Replacing across an entire dismissed token starts a new occurrence; typing/deleting within it does not. */
function editReplacesTriggerToken(previous: string, next: string, triggerKey: string): boolean {
  const triggerPosition = Number.parseInt(triggerKey.slice(triggerKey.indexOf(':') + 1), 10)
  if (!Number.isFinite(triggerPosition) || previous === next) {
    return false
  }
  let commonPrefix = 0
  const maxPrefix = Math.min(previous.length, next.length)
  while (commonPrefix < maxPrefix && previous[commonPrefix] === next[commonPrefix]) {
    commonPrefix += 1
  }
  let commonSuffix = 0
  while (
    commonSuffix < previous.length - commonPrefix &&
    commonSuffix < next.length - commonPrefix &&
    previous[previous.length - 1 - commonSuffix] === next[next.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1
  }
  const removed = previous.length - commonPrefix - commonSuffix
  const inserted = next.length - commonPrefix - commonSuffix
  if (removed === 0 || inserted === 0) {
    return false
  }
  let tokenEnd = triggerPosition + 1
  while (tokenEnd < previous.length && !/\s/.test(previous[tokenEnd])) {
    tokenEnd += 1
  }
  return commonPrefix < tokenEnd && previous.length - commonSuffix > triggerPosition
}
