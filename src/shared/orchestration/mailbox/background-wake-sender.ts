import { BOT_ITEM_MAIL_SENDER } from '../../bots/items/bot-item-mail-sender'

export const AUTOMATION_RUN_OWNER_NOTICE_SENDER = 'orca:automations'
export const BOT_SIDE_CHAT_NOTICE_SENDER = 'orca:side-chat'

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

/** One of Orca's own senders: no agent, chat or terminal is behind it, so nothing to reply to or open. */
export function isOrcaSystemSender(from: string | undefined): boolean {
  return (
    from === BOT_ITEM_MAIL_SENDER ||
    from === AUTOMATION_RUN_OWNER_NOTICE_SENDER ||
    from === BOT_SIDE_CHAT_NOTICE_SENDER ||
    isBackgroundWakeSender(from)
  )
}

/** Whether mail gets a `[Reply: ...]` line: Orca's system senders and plugin handoffs have no reply route. */
export function offersReplyHint(from: string | undefined, type: string | undefined): boolean {
  return !isOrcaSystemSender(from) && !(type === 'handoff' && from?.startsWith('plugin:'))
}
