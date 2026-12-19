import { BOT_ITEM_MAIL_SENDER } from '../../bots/bot-item-mail-sender'

/** Orca's own sender for a chat worker's background-task wake: not the coordinator, and no new work. */
export const BACKGROUND_WAKE_SENDER = 'orca:background-tasks'

/** A background job's exit wake: Orca's sender, or the `orca-bg-wake` helper's name for it. */
export function isBackgroundWakeSender(from: string | undefined): boolean {
  return from === BACKGROUND_WAKE_SENDER || from === 'orca-bg-wake'
}

/** The name a send is stored under: both names of a background-task wake become Orca's one sender. */
export function storedSenderName(from: string | undefined): string | undefined {
  return isBackgroundWakeSender(from) ? BACKGROUND_WAKE_SENDER : from
}

/** A plugin handoff names its sender but has no Orca return mailbox. */
export function offersReplyHint(from: string | undefined, type: string | undefined): boolean {
  if (type === 'handoff' && from?.startsWith('plugin:')) {
    return false
  }
  return from !== BOT_ITEM_MAIL_SENDER && !isBackgroundWakeSender(from)
}
