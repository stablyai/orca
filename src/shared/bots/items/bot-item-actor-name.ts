// Who made an item event, as Activity names them: You, the owner or a teammate by name, Orca, the bot,
// the maker, or another agent.
import type { Bot } from '../../bot-types'
import type { BotItem, BotItemActor, BotItemEvent } from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** Orca's own system entries never show an avatar or "Orca" sender header. */
export function showsBotItemSenderHeader(actor: Pick<BotItemActor, 'kind'>): boolean {
  return actor.kind !== 'orca'
}

/** `viewer`: the bot as this computer has it; a teammate's copy says who is looking (`shareViewer`).
 *  `viewerAccountId`: the signed-in account on this computer, for non-share paired hosts. */
export function botItemActorName(
  event: BotItemEvent,
  item: BotItem,
  t: Translate,
  viewer?: Pick<Bot, 'shareViewer'>,
  viewerAccountId?: string | null
): string {
  const you = t('bots.items.activity.you', 'You')
  switch (event.actor.kind) {
    case 'owner': {
      const { person } = event.actor
      const looking = viewer?.shareViewer
      if (person) {
        const selfAccountId = looking?.accountId ?? viewerAccountId
        return selfAccountId && person.accountId === selfAccountId ? you : person.name
      }
      return looking ? (looking.ownerName ?? t('bots.items.filter.owner', 'Owner')) : you
    }
    case 'orca':
      return 'Orca'
    case 'bot':
      if (event.actor.botId === item.owner.botId) {
        return item.owner.name ?? ''
      }
      return event.actor.botId === item.madeBy?.botId
        ? (item.madeBy.name ?? '')
        : t('bots.items.activity.anotherAgent', 'Another agent')
  }
}
