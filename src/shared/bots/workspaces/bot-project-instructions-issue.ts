// Why a bound Project's instructions file reached a bot's prompt cut, or not at all.

export const PROJECT_INSTRUCTIONS_MAX_BYTES = 32_768

/** `notAllowed`: an absolute path, a symlink, not a regular file, or outside the project's root. */
export const BOT_PROJECT_INSTRUCTIONS_ISSUE_KINDS = [
  'truncated',
  'notFound',
  'notAllowed',
  'unreadable',
  'noLocalCheckout'
] as const

export type BotProjectInstructionsIssueKind = (typeof BOT_PROJECT_INSTRUCTIONS_ISSUE_KINDS)[number]

/** The issue the bot's host met when it last read `path` for a launch. */
export type BotProjectInstructionsIssue = {
  path: string
  issue: BotProjectInstructionsIssueKind
}
