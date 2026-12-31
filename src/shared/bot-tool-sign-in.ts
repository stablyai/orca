// Orca's own sign-in to a bot's app, as a client sees it: state only, never a token or a URL query.
import { z } from 'zod'
import { englishTranslate, type CopyTranslate } from './i18n/english-translate'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { pastedReturnAddress } from './pasted-return-address'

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

export type BotToolSignInFailure =
  | 'no-tool'
  | 'unsupported'
  | 'unavailable'
  | 'expired'
  | 'cancelled'
  | 'denied'
  | 'issuer-mismatch'
  | 'refused'
  | 'superseded'
  /** The computer has no system keyring, so Orca can't keep the tokens a sign-in would return. */
  | 'no-keyring'
  /** Started from a phone or the web: v1 signs in only from Orca on the bot's computer. */
  | 'desktop-only'

/**
 * How a sign-in failed. `privateOrigin`: with `unavailable`, the sign-in server Orca refused because
 * it is on a private address while the app is public; a client that predates it reads `code` alone.
 */
export type BotToolSignInFailed = { code: BotToolSignInFailure; privateOrigin?: string }

/** A Connect in progress, as `bots.tools.signInStatus` reports it. */
export type BotToolSignInProgress =
  | { state: 'idle' }
  /** The browser is open at `authorizationOrigin`; `expiresAt` is epoch ms. */
  | { state: 'waiting'; attemptId: string; authorizationOrigin: string; expiresAt: number }
  | { state: 'done' }
  | ({ state: 'failed' } & BotToolSignInFailed)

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
  | ({ state: 'failed' } & BotToolSignInFailed)
)

/** A failure in the reader's words (English by default); `host` names the computer running the bot. */
export function botToolSignInFailureWords(
  failure: BotToolSignInFailure | BotToolSignInFailed,
  host: string,
  t: CopyTranslate = englishTranslate
): string {
  const { code, privateOrigin }: BotToolSignInFailed =
    typeof failure === 'string' ? { code: failure } : failure
  switch (code) {
    case 'unsupported':
      return t('bots.tools.signInFailure.unsupported', 'This app isn’t supported yet.')
    case 'unavailable':
      return privateOrigin
        ? t(
            'bots.tools.signInFailure.privateSignInServer',
            'This app’s sign-in server, {{origin}}, is on a private address. Orca blocks that for an app on a public address.',
            { origin: privateOrigin }
          )
        : t(
            'bots.tools.signInFailure.unavailable',
            'Can’t reach this app. Check the address, then try again.'
          )
    case 'no-tool':
      return t('bots.tools.signInFailure.noTool', 'This bot no longer has that tool.')
    case 'no-keyring':
      return t(
        'bots.tools.signInFailure.noKeyring',
        'This computer has no system keyring, so Orca can’t save a sign-in here.'
      )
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

const AddressRefusalData = lazyZodSchema(() =>
  z.object({
    toolAddress: z.object({
      code: z.enum(['unsupported', 'unavailable']),
      privateOrigin: z.string().optional(),
      /** The server refused, when several were added at once. */
      server: z.string().optional()
    })
  })
)
type BotToolAddressData = z.infer<typeof AddressRefusalData>

function addressRefusalWords(
  { server, ...failure }: BotToolAddressData['toolAddress'],
  t: CopyTranslate = englishTranslate
): string {
  // Neither code's words name the host.
  const message = botToolSignInFailureWords(failure, '', t)
  return server === undefined
    ? message
    : t('bots.tools.signInFailure.forServer', '{{server}}: {{message}}', { server, message })
}

/** Why a new tool's address can't be used: RPC sends its English as the message and `data` with it. */
export class BotToolAddressError extends Error {
  readonly data: BotToolAddressData

  constructor(toolAddress: BotToolAddressData['toolAddress'], options?: ErrorOptions) {
    super(addressRefusalWords(toolAddress), options)
    this.data = { toolAddress }
  }
}

/** A refused address in the reader's words; null when an error's `data` holds none known here. */
export function botToolAddressRefusalText(data: unknown, t: CopyTranslate): string | null {
  const refusal = AddressRefusalData.safeParse(data).data
  return refusal ? addressRefusalWords(refusal.toolAddress, t) : null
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
    address = new URL(pastedReturnAddress(pasted, attempt.redirectUri))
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
