// The history is JSON on one line, so nothing said in the room can end its block early. That line may
// hold U+2028, which `.` does not match.
const ROOM =
  /(?:This thread is titled [^\n]*\n)?You are responding in the shared group [^\n]*\n\n<quoted_room_history>\n[^\n]*\n<\/quoted_room_history>\n\n/
const POST_LABEL = /(?:[^\n]*\n\n)?[^\n]* \(room message [^)\s]*\):\n/
const BEFORE_POST_WORDS = new RegExp(`^${ROOM.source}${POST_LABEL.source}`)
// An automation's own run leads with its instructions.
const AFTER_RUN_INSTRUCTIONS = new RegExp(
  `\n\n${ROOM.source}The instructions above are your owner's automation [^\n]*$`
)

/** The words of the post or the automation a room turn serves, without what `botGroupTurnBody` wrote
 *  around them, such as the room's history; any other message as it is. */
export function botGroupTurnWords(text: string): string {
  return text.replace(BEFORE_POST_WORDS, '').replace(AFTER_RUN_INSTRUCTIONS, '')
}

/** Whether a message is a room turn's for a post, as `botGroupTurnBody` wrote it. */
export const isBotGroupTurnText = (text: string): boolean => BEFORE_POST_WORDS.test(text)
