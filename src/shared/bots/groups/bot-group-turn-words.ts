import { BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL } from './bot-group-announcement'

// The history is JSON on one line, so nothing said in the room can end its block early. That line may
// hold U+2028, which `.` does not match.
const HISTORY = /[^\n]*\n\n<quoted_room_history>\n[^\n]*\n<\/quoted_room_history>\n\n/.source
const ROOM = `(?:This thread is titled [^\n]*\n)?You are responding in the shared group ${HISTORY}`
const POST_LABEL = /(?:[^\n]*\n\n)?[^\n]* \(room message [^)\s]*\):\n/.source

const ROOM_TURN = new RegExp(`^${ROOM}${POST_LABEL}`)
const AROUND_ROOM_WORDS = [
  // Another note of Orca can come first.
  new RegExp(`(?<=^|\n\n)${ROOM}${POST_LABEL}`),
  // An automation's own run leads with its instructions.
  new RegExp(`\n\n${ROOM}The instructions above are your owner's automation [^\n]*$`),
  // A member on another computer is asked by mail: under the lines that name the sender and the subject, and
  // several at once if more than one was waiting.
  new RegExp(`(?<=^|\n)You are answering in the shared group ${HISTORY}`, 'g')
]

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ANNOUNCEMENT = `${escapeRegExp(BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL)}\\n[^\\n]*\\n\\n`
const TURN_AFTER_ANNOUNCEMENT = new RegExp(
  `${ANNOUNCEMENT}(?=(?:${ROOM}${POST_LABEL}|${ROOM}The instructions above are your owner's automation [^\\n]*|You are answering in the shared group ${HISTORY}))`,
  'g'
)

function withoutAnnouncementBeforeTurn(text: string): string {
  return text.replace(TURN_AFTER_ANNOUNCEMENT, '')
}

/** The words of the post or the automation a room turn serves, without what was written around them,
 *  such as the room's history; any other message as it is. */
export function botGroupTurnWords(text: string): string {
  return AROUND_ROOM_WORDS.reduce(
    (words, around) => words.replace(around, ''),
    withoutAnnouncementBeforeTurn(text)
  )
}

/** Whether a message is a room turn's for a post, as `botGroupTurnBody` wrote it. */
export const isBotGroupTurnText = (text: string): boolean =>
  ROOM_TURN.test(withoutAnnouncementBeforeTurn(text))
