import type { BotItemStatus } from './bot-items'

/** A linked item as its link shows it: `Backend #4`, opened by the link's uid. */
export type BotItemLinkedItem = {
  number: number
  owner: { botId: string; name: string | null }
  title: string
  status: BotItemStatus
}

/** `Backend #4`, or `#4` when its bot isn't known. */
export function botItemLinkedItemName(item: BotItemLinkedItem): string {
  return item.owner.name ? `${item.owner.name} #${item.number}` : `#${item.number}`
}
