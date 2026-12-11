import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../native-chat/input/composer/agent-image-paste'

const QUOTED_ROOM_HISTORY = /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu
// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c[^\u201d]*\u201d|"[^"\n]*"/gu
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
const UNADDRESSED_PROSE =
  /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"/gmu
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const ROOTED_FILE_REFERENCE = /@(?:[\\/~]|[a-zA-Z]:[\\/])\S*/gmu
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(`${ROOTED_FILE_REFERENCE.source}|${unaddressed.source}`, 'gmu')
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const blank = (span: string) => ' '.repeat(span.length)

export function blankBotGroupReplyReferences(text: string): string {
  return text
    .replace(QUOTED_ROOM_HISTORY, blank)
    .replace(QUOTED_FILE_REFERENCES, blank)
    .replace(ROOTED_FILE_REFERENCE, blank)
}

export function blankBotGroupMentionText(text: string, reply: boolean): string {
  return text
    .replace(QUOTED_FILE_REFERENCES, blank)
    .replace(reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT, blank)
}

export function blankBotGroupQuotedHistory(text: string): string {
  return text.replace(QUOTED_ROOM_HISTORY, blank)
}
