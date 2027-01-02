/** Listed only for an account whose bots may work under their own name where no account is connected. */
export const CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE = 'bots.ownName'

/** Under whose name a bot works in a service. `bot`: its own, as no account is connected; `canSignIn`:
 *  signing in on its computer would change that; `onTeam`: a team's bot, which only an account connected
 *  to it changes; `personsGitFirst`: git there asks for the person's own login first. `stopped`: that
 *  account's sign-in no longer works. `connected`: an account given to this bot, not the one signed in
 *  on its computer. */
export type ConnectorWorksAs =
  | { kind: 'account'; name: string; connected?: true }
  | { kind: 'stopped'; name: string }
  | { kind: 'bot'; canSignIn: boolean; onTeam?: true; personsGitFirst?: true }

/** `none`: the bot can't work on GitHub on its computer yet. */
export type GitHubWorksAs = ConnectorWorksAs | { kind: 'none' }
