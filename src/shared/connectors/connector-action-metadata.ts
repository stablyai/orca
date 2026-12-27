// Keep CLI command discovery independent of bot records and action schemas.
export const CORE_CHAT_VERBS = [
  'find',
  'check',
  'read',
  'post',
  'attach',
  'react',
  'edit',
  'delete'
] as const
export type CoreChatVerb = (typeof CORE_CHAT_VERBS)[number]

/** Connector calls that post as a bot chat and say whom its turn acts for: the CLI sends its session
 *  and the host verifies it, so a chat can only speak for its own turn. A reaction too: the host
 *  tells the cloud it is the owner's only for a chat it verified. Reading who asked its turn too. */
export const CONNECTOR_POST_METHOD_NAMES = [
  'connector.act',
  'connector.reply',
  'connector.react',
  'connector.leaveThread',
  'connector.wakeReplyPlace',
  'connector.postOwner',
  'connector.turnAsker'
] as const

// The most files one `orca bot reply` posts with its words.
export const CONNECTOR_REPLY_MAX_FILES = 10
// The most buttons one `orca bot reply` offers, and the longest label each takes (Slack's own cap).
export const CONNECTOR_REPLY_MAX_CHOICES = 10
export const CONNECTOR_REPLY_CHOICE_MAX_CHARS = 75
