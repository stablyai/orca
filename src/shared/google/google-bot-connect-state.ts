// Whether a bot may use Google and where this host's Google sign-in stands, as separate facts; each
// caller (offer, a bot's setup start, `bot connectors`, Add connector) picks its own step from them.
import type { Bot } from '../bot-types'
import { quotePosixDoubleQuotedUnlessPlain } from '../shell/launch/shell-argument-quoting'
import type { GoogleAccountView } from './google-connect-types'
import { botGoogleAccess, botMayUseGoogleAccount } from './google-bot-accounts'
import { googleSetupRunActive, type GoogleSetupRun } from './google-setup-run'
import { CONNECTOR_OFFER_NO_DIRECTIONS } from '../bots/connector-offer-directions'

export type GoogleHostConnect = 'no-app' | 'signed-out' | 'reconnect' | 'connected'

export type GoogleBotConnectState = {
  /** The owner turned Google on for this bot. */
  allowed: boolean
  host: GoogleHostConnect
}

export function googleBotConnectState(input: {
  allowed: boolean
  client: unknown
  accounts: readonly Pick<GoogleAccountView, 'status'>[]
}): GoogleBotConnectState {
  const { allowed, client, accounts } = input
  const host: GoogleHostConnect = accounts.some((account) => account.status === 'connected')
    ? 'connected'
    : accounts.length > 0
      ? 'reconnect'
      : client
        ? 'signed-out'
        : 'no-app'
  return { allowed, host }
}

/** One bot's Google, as `topo bot connectors` and its Google row read it: only the host accounts it may use. */
export function botGoogleConnectState<A extends Pick<GoogleAccountView, 'email' | 'status'>>(
  bot: Pick<Bot, 'google' | 'googleAccounts'>,
  host: { client: unknown; accounts: readonly A[] }
): GoogleBotConnectState & { accounts: A[] } {
  const access = botGoogleAccess(bot)
  const accounts = host.accounts.filter((account) => botMayUseGoogleAccount(access, account.email))
  return {
    ...googleBotConnectState({ allowed: bot.google === true, client: host.client, accounts }),
    accounts
  }
}

/** Setting up, on the bot's Google row: a setup runs and the bot can't use Google yet. A run left
 *  open after Google started working some other way doesn't count. */
export function botGoogleSettingUp(
  state: GoogleBotConnectState,
  run: Pick<GoogleSetupRun, 'state'> | null | undefined
): boolean {
  return googleSetupRunActive(run) && !(state.allowed && state.host === 'connected')
}

/** What a bot's ask for Google comes to: nothing to do, a Connect card, or (where no owner window can
 *  answer a card) a line saying what to do. A bot's setup start with no app here runs the setup instead. */
export type GoogleBotAsk = {
  kind: 'on' | 'card' | 'server'
  message: string
}

export function googleBotAsk(
  state: GoogleBotConnectState,
  context: { from: 'offer' | 'start'; headless: boolean; botName: string }
): GoogleBotAsk {
  const { from, headless, botName } = context
  if (state.allowed && state.host === 'connected') {
    // An offer while on is the owner wanting another account: the Connected card adds one.
    return from === 'offer' && !headless
      ? {
          kind: 'card',
          message:
            "Google is already on for you. Your owner now sees Google's Connected card in this chat, where they can add another Google account. `topo bot connectors` shows each account and which is the default; pass --account to use another."
        }
      : {
          kind: 'on',
          message: headless
            ? 'Google is on for you and signed in; no card was shown. Your owner adds another Google account with `topo google connect` in a terminal on this server. `topo bot connectors` shows each account and which is the default.'
            : 'Google is on for you and signed in; no card was shown. `topo bot connectors` shows each service.'
        }
  }
  if (headless) {
    return { kind: 'server', message: serverLine(state, botName) }
  }
  return {
    kind: 'card',
    message:
      from === 'start'
        ? "Google's app is already on this computer, so there is no app to make: your owner now sees a Connect card for Google in this chat instead. End your turn; their answer reaches you."
        : `Your owner now sees a Connect card for Google in this chat; it turns to Connected once they connect it.${CONNECTOR_OFFER_NO_DIRECTIONS}`
  }
}

function serverLine(state: GoogleBotConnectState, botName: string): string {
  switch (state.host) {
    case 'connected':
<<<<<<< HEAD
      return `No card was shown. Your owner turns Google on for you with \`topo google bot ${botName} --on\` in a terminal on this server.`
=======
      return `No card was shown. Your owner turns Google on for you with \`orca google bot ${quotePosixDoubleQuotedUnlessPlain(botName)} --on\` in a terminal on this server.`
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    case 'signed-out':
    case 'reconnect':
      return "No card was shown. A Google app is configured on this server, but its account needs signing in (or reconnecting) here; turning Google on for you alone won't fix it."
    case 'no-app':
      return 'No card was shown. Google has no app configured on this server; start setup here with `topo bot google-setup start`.'
  }
}
