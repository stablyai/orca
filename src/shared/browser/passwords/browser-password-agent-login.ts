/**
 * Contract for an agent signing a browser tab in with a login saved in Orca's own vault.
 *
 * Trust layout: the agent names a page and, at most, which saved login; main finds the login,
 * asks a person, and hands the password to the tab's preload. No password ever crosses the RPC
 * boundary in either direction, and no shape in this file has a field that could carry one.
 */

/** One saved login an agent may ask Orca to use. Never carries the password. */
export type BrowserPasswordAgentLoginEntry = {
  id: string
  /** `scheme://host[:port]`; always exactly the tab's origin (no sibling subdomains). */
  origin: string
  username: string
  lastUsedAt: number | null
}

export type BrowserPasswordAgentLoginsResult = {
  /** The tab's current origin the list was matched against. */
  origin: string
  entries: BrowserPasswordAgentLoginEntry[]
}

/**
 * How a `login` ended.
 * - signed_in: submitted and the login tracker judged it worked.
 * - filled: filled without `--submit`, or a username-only step was filled (and submitted, if
 *   asked) and the site now wants the next step; the agent drives the page from here.
 * - ambiguous: several saved logins fit; `candidates` lists them, nothing was filled.
 * - no_vault_item: no saved login for this exact origin (or for the given entry/username).
 * - no_login_form: the page shows no fillable sign-in form (none found, hidden, or disabled).
 * - needs_human: the site wants something only a person can give (passkey, SMS or email code,
 *   CAPTCHA, new-device check), or the form pins another account's username.
 * - denied: the person declined, or the confirmation could not be shown. Nothing was filled.
 * - failed: submitted and the site rejected it, or Orca could not write the record of this use
 *   and filled nothing. Orca never resubmits.
 * - page_tainted: agent script ran in, or network capture/interception is on for, this document.
 * - timeout: submitted but no verdict before the deadline, or the page left mid-check.
 */
export type BrowserPasswordAgentLoginStatus =
  | 'signed_in'
  | 'filled'
  | 'ambiguous'
  | 'no_vault_item'
  | 'no_login_form'
  | 'needs_human'
  | 'denied'
  | 'failed'
  | 'page_tainted'
  | 'timeout'

export const BROWSER_PASSWORD_AGENT_LOGIN_STATUSES = [
  'signed_in',
  'filled',
  'ambiguous',
  'no_vault_item',
  'no_login_form',
  'needs_human',
  'denied',
  'failed',
  'page_tainted',
  'timeout'
] as const satisfies readonly BrowserPasswordAgentLoginStatus[]

export type BrowserPasswordAgentLoginResult = {
  status: BrowserPasswordAgentLoginStatus
  /** The saved login that was used or offered to the person; absent when none was chosen. */
  entryId?: string
  /** Only with `ambiguous`: the logins to choose from with `--entry`. */
  candidates?: BrowserPasswordAgentLoginEntry[]
  /** One plain sentence for the agent. Never a value read from the page or the vault password. */
  detail?: string
}

/** RPC params for `browser.passwordLogin`: names a page and a login, never a value. */
export type BrowserPasswordAgentLoginRequest = {
  page: string
  worktree?: string
  entry?: string
  username?: string
  submit?: boolean
}

// ── Main ↔ guest preload ──────────────────────────────────────────────────────

/** What main asks the preload to do for an agent login. The preload picks the form itself. */
export type BrowserPasswordAgentFillRequest = {
  requestId: string
  /** Null when the saved login has no username. */
  username: string | null
  password: string
  submit: boolean
}

/**
 * The preload's answer. `filled-username` means only a username step was on the page.
 * `challenge` means a one-time-code, CAPTCHA or passkey screen is showing instead of a login form.
 */
export type BrowserPasswordAgentFillOutcome =
  | 'filled'
  | 'filled-username'
  | 'no-form'
  | 'challenge'
  | 'field-gone'
  | 'not-visible'
  | 'not-editable'
  | 'username-mismatch'

export type BrowserPasswordAgentFillResult = {
  requestId: string
  outcome: BrowserPasswordAgentFillOutcome
  /** True when the preload submitted the form after filling. */
  submitted: boolean
}

/** What the preload reports while main waits for a submitted agent login's verdict. */
export type BrowserPasswordAgentChallengeProbe = { requestId: string }
export type BrowserPasswordAgentChallengeProbeResult = { requestId: string; challenge: boolean }
/** Sent when a tab that once had an agent login fill shows a document again (back/forward cache). */
export type BrowserPasswordAgentDocumentQuery = { requestId: string }
export type BrowserPasswordAgentDocumentReply = { requestId: string; vaultFilled: boolean }
