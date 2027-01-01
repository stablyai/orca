/** Listed only for an account whose bots may work under their own name where no account is connected. */
export const CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE = 'bots.ownName'

/** Under whose name a bot works in a service. `bot`: its own, as no account is connected; `canSignIn`:
 *  signing in on its computer would change that. `stopped`: that account's sign-in no longer works. */
export type ConnectorWorksAs =
  | { kind: 'account'; name: string }
  | { kind: 'stopped'; name: string }
  | { kind: 'bot'; canSignIn: boolean }
