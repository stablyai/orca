// Which panel shows an item an agent linked by its number: the chat's own home when the item is its
// bot's, or its owner is a member of the home's group (its panel lists only its members' items); else
// the owning bot's page, opened first. Null when no bot listed on that computer owns it. Desktop and
// the phone both pick by it, so an item link opens in the same place on each.
export function botItemPanel<H extends { id: string }, B extends { id: string }>(
  /** `memberIds`: a group's members on this computer; null for a bot's home. */
  home: { bot: H; memberIds: readonly string[] | null },
  ownerId: string,
  hostBots: readonly B[]
): { panel: H | B; opensFirst: B | null } | null {
  if (home.memberIds === null && home.bot.id === ownerId) {
    return { panel: home.bot, opensFirst: null }
  }
  const owner = hostBots.find((bot) => bot.id === ownerId)
  if (!owner) {
    return null
  }
  return home.memberIds?.includes(ownerId)
    ? { panel: home.bot, opensFirst: null }
    : { panel: owner, opensFirst: owner }
}
