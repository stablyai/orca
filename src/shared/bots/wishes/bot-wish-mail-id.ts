// Orca's mail about a wish goes out as item mail does, but names no item: its id tells them apart.
const PREFIX = 'msg_wish_'

/** One for each wish: its chat hears one answer. */
export const botWishMailId = (wishId: string): string => `${PREFIX}${wishId}`

export const isBotWishMail = (id: string): boolean => id.startsWith(PREFIX)
