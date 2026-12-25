import type { BotItemDescriptionFields } from './bot-item-description-snippet'

/** `bot`: a request recorded before Orca kept how it started, or a turn Orca couldn't read. */
export const BOT_ITEM_ORIGIN_KINDS = ['owner', 'person', 'group', 'automation', 'bot'] as const

/** The request an item was made for: display data for grouping items, never instructions. */
export type BotItemOrigin = {
  /** The request's `bot_requests.root_key`, shared across bots. Opaque: compare it, don't parse it. */
  rootKey: string
  /** Who or what started the request, not the turn that made the item. */
  kind: (typeof BOT_ITEM_ORIGIN_KINDS)[number]
  /** When the message that started the request arrived (epoch ms); null unknown. */
  at: number | null
  /** Only words the owner typed at the host's own window, cut to 500 UTF-16 code units; else null. */
  request: string | null
}

/** How a request started; it goes with the request's key. */
export type BotRequestStart = Omit<BotItemOrigin, 'rootKey'>

/** Where an item came from; absent from older hosts and from lists' summaries. */
export type BotItemOriginFields = {
  /** Null for items made before Orca recorded it. */
  origin?: BotItemOrigin | null
  /** The maker's own item `add --from-item` named: the origin joins its `rootKey` alone. */
  fromItem?: { uid: string } | null
}

/** Joined here, not on `BotItem`: bot-items.ts is at its line limit. */
export type BotItemDescriptionAndOriginFields = BotItemDescriptionFields & BotItemOriginFields

/** A stored start, as an item's origin and a bot request's record keep it; null unreadable. */
export function botRequestStartOf(value: unknown): BotRequestStart | null {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return null
  }
  const kind = BOT_ITEM_ORIGIN_KINDS.find((entry) => entry === value.kind)
  if (!kind) {
    return null
  }
  const at = 'at' in value ? value.at : null
  const request = 'request' in value ? value.request : null
  return {
    kind,
    at: typeof at === 'number' && Number.isFinite(at) ? at : null,
    request: typeof request === 'string' && request ? request : null
  }
}

/** A `made` event's origin; null when it has none. */
export function botItemOriginOf(value: unknown): BotItemOrigin | null {
  const start = botRequestStartOf(value)
  const rootKey =
    typeof value === 'object' && value !== null && 'rootKey' in value ? value.rootKey : null
  return start && typeof rootKey === 'string' && rootKey ? { rootKey, ...start } : null
}
