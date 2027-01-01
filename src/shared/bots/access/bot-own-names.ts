/** As whom a bot works in a service. `stopped`: whose sign-in no longer works there, where that is known. */
export type BotWorksAs = 'owner' | 'bot' | { stopped: string }

/** A service that is missing isn't known yet, or differs between workspaces; nothing is said about it. */
export type BotOwnNames = { github?: BotWorksAs; linear?: BotWorksAs }

/** What a bot can use `orca linear` for under its own name. */
export const LINEAR_OWN_NAME_COMMANDS =
  'issue|search|list-issues|team list|comment add|create|status set|assignee set|label add|label remove'
