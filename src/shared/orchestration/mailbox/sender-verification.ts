/** Shown beside a message whose sender Orca did not work out itself. Orca writes no opposite mark. */
export const SENDER_NOT_VERIFIED = 'sender not verified'

/** A name or subject written into one line of output must not start another. */
export function onOneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ')
}

/** For a stored or received message: a sender that sends no information counts as not verified. */
export function isSenderUnverified(message: { sender_unverified?: number }): boolean {
  return message.sender_unverified !== 0
}

/** Names Orca keeps for itself, in any spelling: case, width, spaces and invisible characters. */
export function isReservedSenderName(name: string): boolean {
  return name
    .normalize('NFKC')
    .replace(/[\s\p{C}\p{Default_Ignorable_Code_Point}]/gu, '')
    .toLowerCase()
    .startsWith('orca:')
}

export const RESERVED_SENDER_NAME_ERROR =
  'Names that start with orca: are kept for Orca itself. Nothing was sent.'

/** Heads the Task made from a message to a finished worker, which stores no mail to mark. */
export const UNVERIFIED_FOLLOW_UP_LINE = `[${SENDER_NOT_VERIFIED}] Orca did not work out who sent the message this Task comes from.`
