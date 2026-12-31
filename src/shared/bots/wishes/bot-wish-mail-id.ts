// Orca's mail about a wish goes out as item mail does, but names no item: its id tells them apart.
const PREFIX = 'msg_wish_'

/** One for each wish: its chat hears one answer. Words to the bot before that go by when they were said. */
export const botWishMailId = (wishId: string, toldAt?: number): string =>
  `${PREFIX}${wishId}${toldAt === undefined ? '' : `_${toldAt}`}`

export const isBotWishMail = (id: string): boolean => id.startsWith(PREFIX)
