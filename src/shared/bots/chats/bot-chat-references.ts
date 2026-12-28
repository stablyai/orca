// The link an agent writes to one of its bot's chats (`[words](chat:<id>)`), with the id
// `orca bot chats` prints, and the chat id a link target names.
import { BOT_CHAT_ID_PREFIX } from './bot-chat-row'

const CHAT_TARGET = new RegExp(`^${BOT_CHAT_ID_PREFIX}([A-Za-z0-9][A-Za-z0-9_-]{0,127})$`)

/** The chat id a `chat:<id>` link target names, else null. */
export function botChatReferenceId(target: string | null | undefined): string | null {
  return CHAT_TARGET.exec(target ?? '')?.[1] ?? null
}
