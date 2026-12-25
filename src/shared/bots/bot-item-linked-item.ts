import { formatBotItemNumber, type BotItemLinkView, type BotItemStatus } from './bot-items'

/** A linked item as its link shows it: `Backend #4`, opened by its number. */
export type BotItemLinkedItem = {
  number: number
  owner: { botId: string; name: string | null }
  title: string
  status: BotItemStatus
}

/** An item a write's `item:` ref named; `anotherBot` when it isn't the writing bot's own. */
export type BotItemNamedLink = Pick<BotItemLinkedItem, 'number' | 'owner' | 'title'> & {
  ref: string
  anotherBot: boolean
}

/** `Backend #4`, or `#4` when its bot isn't known. */
export function botItemLinkedItemName(item: Pick<BotItemLinkedItem, 'number' | 'owner'>): string {
  const number = formatBotItemNumber(item.number)
  return item.owner.name ? `${item.owner.name} ${number}` : number
}

/** A `linked` event's refs, each linked item by its name rather than the uid the event stores. */
export function botItemLinkedWords(refs: unknown, links: readonly BotItemLinkView[]): string[] {
  const names = new Map<string, string>(
    links.flatMap((link) =>
      link.kind === 'item' && link.item
        ? [[`item:${link.ref}`, botItemLinkedItemName(link.item)] as const]
        : []
    )
  )
  return Array.isArray(refs) ? refs.map((ref) => names.get(String(ref)) ?? String(ref)) : []
}
