/** As whom a bot works in a service. `account`: one connected to the bot itself. `stopped`: its sign-in
 *  there no longer works. `none`: it can't work there on its computer yet. Everybody who asks the bot can read its rules, so no account of its owner is
 *  named. */
export type BotWorksAs = 'owner' | 'bot' | 'stopped' | 'none' | { account: string; stopped?: true }

/** A service that is missing isn't known yet, or differs between workspaces; nothing is said about it. */
export type BotOwnNames = { github?: BotWorksAs; linear?: BotWorksAs }

/** What a bot can use `orca linear` for under its own name. */
export const LINEAR_OWN_NAME_COMMANDS =
  'issue|search|list-issues|team list|comment add|create|status set|assignee set|label add|label remove'
