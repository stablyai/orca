/** Where the owner put a bot in this device's Bots list, by its host-keyed entry key. */
export type BotSidebarPlacement = {
  /** Left out of the list until Show hidden bots is on. */
  hidden?: true
  /** The main bot's entry key this bot lists under, as one of its helpers. */
  parent?: string
  /** As a main bot: its helpers list under it; absent keeps them folded. */
  helpersOpen?: true
}

export type BotSidebarPlacements = Record<string, BotSidebarPlacement>

export type BotSidebarPlacementPatch = {
  hidden?: boolean
  parent?: string | null
  helpersOpen?: boolean
}

/** Placements kept; the oldest choices go first past this. */
export const BOT_SIDEBAR_PLACEMENTS_MAX = 500

function normalizePlacement(key: string, value: unknown): BotSidebarPlacement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const saved: Partial<Record<keyof BotSidebarPlacement, unknown>> = value
  const placement: BotSidebarPlacement = {}
  if (saved.hidden === true) {
    placement.hidden = true
  }
  if (typeof saved.parent === 'string' && saved.parent.length > 0 && saved.parent !== key) {
    placement.parent = saved.parent
  }
  if (saved.helpersOpen === true) {
    placement.helpersOpen = true
  }
  return Object.keys(placement).length > 0 ? placement : null
}

/** Saved or relayed placements, anything malformed dropped. */
export function normalizeBotSidebarPlacements(value: unknown): BotSidebarPlacements {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const kept = Object.entries(value).flatMap(([key, saved]) => {
    const placement = normalizePlacement(key, saved)
    return placement ? [[key, placement] as const] : []
  })
  return Object.fromEntries(kept.slice(-BOT_SIDEBAR_PLACEMENTS_MAX))
}

/** The placements with one bot's changed (false or null clears a field), newest last, capped. */
export function withBotSidebarPlacement(
  placements: Readonly<BotSidebarPlacements>,
  key: string,
  patch: BotSidebarPlacementPatch
): BotSidebarPlacements {
  const merged: Record<string, unknown> = { ...placements[key] }
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue
    }
    if (value === false || value === null) {
      delete merged[field]
    } else {
      merged[field] = value
    }
  }
  const next = Object.entries(placements).filter(([existing]) => existing !== key)
  const placement = normalizePlacement(key, merged)
  if (placement) {
    next.push([key, placement])
  }
  return Object.fromEntries(next.slice(-BOT_SIDEBAR_PLACEMENTS_MAX))
}

export type NestedBotSidebarEntries<E> = {
  /** Rows in list order: each main bot followed by its helpers while they are open. */
  entries: E[]
  /** A listed helper's main bot key. */
  parentOf: ReadonlyMap<string, string>
  /** A main bot's helpers, listed or folded. */
  helpers: ReadonlyMap<string, readonly E[]>
}

/** The arranged rows with hidden bots left out and helpers moved under their main bot, one level
 *  deep. A helper whose main bot isn't listed, or is hidden, lists on its own; `keep` (the open bot) always lists. */
export function nestBotSidebarEntries<E extends { id: string; kind: 'bot' | 'group' }>(
  arranged: readonly E[],
  placements: Readonly<BotSidebarPlacements>,
  options: { showHidden: boolean; keep: (id: string) => boolean }
): NestedBotSidebarEntries<E> {
  const listed = arranged.filter(
    (entry) => options.showHidden || !placements[entry.id]?.hidden || options.keep(entry.id)
  )
  const listedBots = new Set(listed.flatMap((entry) => (entry.kind === 'bot' ? [entry.id] : [])))
  const mainOf = (entry: E): string | null => {
    const parent = entry.kind === 'bot' ? placements[entry.id]?.parent : undefined
    // A hidden main bot takes no helpers, even while it lists (open, or Show hidden bots).
    if (!parent || !listedBots.has(parent) || placements[parent]?.hidden) {
      return null
    }
    // One level: a bot placed under another listed bot takes no helpers, so a cycle lists both.
    const grandparent = placements[parent]?.parent
    return grandparent && listedBots.has(grandparent) ? null : parent
  }
  const helpers = new Map<string, E[]>()
  const parentOf = new Map<string, string>()
  for (const entry of listed) {
    const main = mainOf(entry)
    if (main) {
      helpers.set(main, [...(helpers.get(main) ?? []), entry])
    }
  }
  const entries: E[] = []
  for (const entry of listed) {
    if (mainOf(entry)) {
      continue
    }
    entries.push(entry)
    const own = helpers.get(entry.id) ?? []
    const open = placements[entry.id]?.helpersOpen === true
    for (const helper of own) {
      if (open || options.keep(helper.id)) {
        entries.push(helper)
        parentOf.set(helper.id, entry.id)
      }
    }
  }
  return { entries, parentOf, helpers }
}
