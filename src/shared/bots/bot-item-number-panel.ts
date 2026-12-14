// Which panel shows an item an agent linked by its number: the chat's own home when the item is its
// bot's, or the home is a group's (its panel lists its members' items); else the owning bot's page,
// opened first. Null when no bot listed on that computer owns it. Desktop and the phone both pick
// by it, so an item link opens in the same place on each.
export function botItemPanel<H extends { id: string }, B extends { id: string }>(
  home: { bot: H; group: boolean },
  ownerId: string,
  hostBots: readonly B[]
): { panel: H | B; opensFirst: B | null } | null {
  if (home.group || home.bot.id === ownerId) {
    return { panel: home.bot, opensFirst: null }
  }
  const owner = hostBots.find((bot) => bot.id === ownerId)
  return owner ? { panel: owner, opensFirst: owner } : null
}
