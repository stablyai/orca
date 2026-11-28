// The one wake Orca sends a bot's Home Chat when its question to its owner has gone unanswered for an
// hour: Orca's item mail, named by the item and the ask it re-checks, so no two asks share one.
import { BOT_ITEM_MAIL_ID_PREFIX } from './bot-item-note-runs'
import { botItemEventId } from './bot-items'

const RECHECK_MAIL_ID_PREFIX = `${BOT_ITEM_MAIL_ID_PREFIX}recheck_`

/** `msg_item_recheck_<item uid>_e<ask>`: a restored items file reuses event ids, never uids. */
export function botItemAskRecheckMailId(uid: string, ask: number): string {
  return `${RECHECK_MAIL_ID_PREFIX}${uid}_${botItemEventId(ask)}`
}

export function isBotItemAskRecheckMailId(id: string): boolean {
  return id.startsWith(RECHECK_MAIL_ID_PREFIX)
}

/** A turn only re-check wakes opened: its end is no news to the owner (no unread mark, no notice). */
export function isBotItemAskRecheckTurn(openerMail: readonly string[] | undefined): boolean {
  return (
    openerMail !== undefined &&
    openerMail.length > 0 &&
    openerMail.every(isBotItemAskRecheckMailId)
  )
}
