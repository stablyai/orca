/** Where a bot works under its own name, not as its owner. */
export type BotOwnNames = { github: boolean; linear: boolean }

/** What a bot can use `orca linear` for under its own name. */
export const LINEAR_OWN_NAME_COMMANDS =
  'issue|search|list-issues|team list|comment add|create|status set|assignee set|label add|label remove'
