// Orca's mail about a wish goes out as item mail does, but names no item: its id tells them apart.
const PREFIX = 'msg_wish_'

export const botWishMailId = (wishId: string, at: number): string => `${PREFIX}${wishId}_${at}`

export const isBotWishMail = ({ id }: { id: string }): boolean => id.startsWith(PREFIX)
