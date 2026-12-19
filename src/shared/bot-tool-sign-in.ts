// Orca's own sign-in to a bot's app, as a client sees it: state only, never a token or a URL query.
import { englishTranslate, type CopyTranslate } from './i18n/english-translate'

/** A tool row's sign-in. Present only on tools Orca signs in to; any other tool has none. */
export type BotToolSignInStatus =
  /** `limited`: the app gave no refresh token, so it works until its token expires. */
  | { state: 'signed-in'; limited: boolean }
  | { state: 'signed-out'; problem?: BotToolSignInProblem }
  /**
   * The app refused the stored sign-in: "Sign in again". `unreadable`: what's saved for it doesn't
   * open on this computer (a reset keychain), so it may also be a key to enter again.
   */
  | { state: 'lost'; problem?: BotToolSignInProblem; unreadable?: true }

/** What's saved for it doesn't open on this computer: sign in again, or enter its key again. */
export function botToolSignInUnreadable(
  signIn: { state: string; unreadable?: unknown } | undefined
): boolean {
  return signIn?.state === 'lost' && signIn.unreadable === true
}

/** Why the last sign-in couldn't start, kept until the next one: "This app isn't supported yet" or "Can't reach". */
export type BotToolSignInProblem = 'unsupported' | 'unreachable'

/** What an address needs, from discovery (Add by URL). */
export type BotToolAuthKind =
  /** It answered MCP without a sign-in and names no authorization server. */
  | 'none'
  /** Orca signs in to it. */
  | 'oauth'
  /** It needs a sign-in Orca can't make yet (no dynamic registration). */
  | 'unsupported'
  /** No answer to decide on; try again. */
  | 'unavailable'
  /** The named sign-in server resolved to a private address for a public app. */
  | 'private-endpoint'

export type BotToolSignInFailure =
  | 'no-tool'
  | 'unsupported'
  | 'unavailable'
  | 'private-endpoint'
  | 'expired'
  | 'cancelled'
  | 'denied'
  | 'issuer-mismatch'
  | 'refused'
  | 'superseded'
  /** Started from a phone or the web: v1 signs in only from Orca on the bot's computer. */
  | 'desktop-only'

/** A Connect in progress, as `bots.tools.signInStatus` reports it. */
export type BotToolSignInProgress =
  | { state: 'idle' }
  /** The browser is open at `authorizationOrigin`; `expiresAt` is epoch ms. */
  | { state: 'waiting'; attemptId: string; authorizationOrigin: string; expiresAt: number }
  | { state: 'done' }
  | { state: 'failed'; code: BotToolSignInFailure }

/**
 * A sign-in the bot's host runs for another device (`bots.tools.signIn.*`), as only that device sees
 * it: the device opens `authorizationUrl` itself and sends back the query its browser returned to
 * `redirectUri`. `revision` grows with each change, for `wait`.
 */
export type BotToolSignInAttemptView = {
  flowId: string
  revision: number
  expiresAt: number
} & (
  | { state: 'waiting'; authorizationUrl: string; redirectUri: string }
  /** The returned code is being exchanged and stored. */
  | { state: 'finishing' }
  | { state: 'done' }
  | { state: 'failed'; code: BotToolSignInFailure }
)

/** A failure in the reader's words (English by default); `host` names the computer running the bot. */
export function botToolSignInFailureWords(
  code: BotToolSignInFailure,
  host: string,
  t: CopyTranslate = englishTranslate
): string {
  switch (code) {
    case 'unsupported':
      return t('bots.tools.signInFailure.unsupported', 'This app isn’t supported yet.')
    case 'unavailable':
      return t(
        'bots.tools.signInFailure.unavailable',
        'Can’t reach this app. Check the address, then try again.'
      )
    case 'private-endpoint':
      return t(
        'bots.tools.signInFailure.privateEndpoint',
        'The sign-in server resolved to a private address, which Orca blocks for an app on the public internet. If this is your organization’s internal sign-in server, add or edit the tool with Allow private sign-in server.'
      )
    case 'no-tool':
      return t('bots.tools.signInFailure.noTool', 'This bot no longer has that tool.')
    case 'desktop-only':
      return t('bots.tools.signInFailure.desktopOnly', 'Sign in from Orca on {{host}}.', { host })
    case 'denied':
      return t('bots.tools.signInFailure.denied', 'Access wasn’t allowed.')
    case 'expired':
      return t('bots.tools.signInFailure.expired', 'The sign-in expired. Try again.')
    case 'cancelled':
    case 'issuer-mismatch':
    case 'refused':
    case 'superseded':
      return t('bots.tools.signInFailure.couldNotSignIn', 'Couldn’t sign in. Try again.')
  }
}

/**
 * Checks an address pasted after a host-run sign-in against the attempt before it is sent: the
 * attempt's return address and state, no userinfo, fragment or repeated parameter. Answers the query
 * to send, or null. The host checks again; this only catches a wrong paste early.
 */
export function botToolSignInPastedQuery(
  pasted: string,
  attempt: { authorizationUrl: string; redirectUri: string }
): string | null {
  let address: URL
  let expected: URL
  let state: string | null
  try {
    address = new URL(pasted.trim())
    expected = new URL(attempt.redirectUri)
    state = new URL(attempt.authorizationUrl).searchParams.get('state')
  } catch {
    return null
  }
  const names = [...address.searchParams.keys()]
  const ok =
    address.protocol === expected.protocol &&
    address.host === expected.host &&
    address.pathname === expected.pathname &&
    !address.username &&
    !address.password &&
    !address.hash &&
    new Set(names).size === names.length &&
    state !== null &&
    address.searchParams.get('state') === state
  return ok ? address.search.slice(1) : null
}
