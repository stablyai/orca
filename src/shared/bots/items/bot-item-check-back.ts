import type { BotItemEvent } from './bot-items'

export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'

// Stored events use numeric IDs. Activity entries have the same actor and data with display IDs.
type CheckBackEvent = Pick<BotItemEvent, 'actor' | 'data'> & { kind: string }

export function isCheckBack(event: CheckBackEvent): boolean {
  return (
    event.kind === 'commented' &&
    event.actor.kind === 'orca' &&
    event.actor.why === BOT_ITEM_WAITING_CHECK_BACK_WHY
  )
}

export function isQuestionCheckBack(
  event: CheckBackEvent
): event is CheckBackEvent & { data: { questionEvent: number } } {
  return isCheckBack(event) && typeof event.data.questionEvent === 'number'
}
