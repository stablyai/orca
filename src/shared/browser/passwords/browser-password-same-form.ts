import type {
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture
} from './browser-passwords-types'

// Proton's rule: a form still on screen this long after submit means the login failed.
export const BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS = 6000
export const BROWSER_PASSWORD_RETRACTION_MS = 10_000

export function samePasswordInput(
  a: BrowserPasswordGuestCapture,
  b: BrowserPasswordGuestCapture
): boolean {
  return (
    a.formSignature === b.formSignature &&
    a.action === b.action &&
    a.username === b.username &&
    a.password === b.password &&
    a.newPassword === b.newPassword
  )
}

const MAX_ENDPOINT_LENGTH = 2048

export function webEndpoint(url: string | null | undefined): string | null {
  // Never parse or keep an unbounded GET query while the login is pending.
  const path = url?.slice(0, MAX_ENDPOINT_LENGTH + 1).split(/[?#]/, 1)[0]
  const parsed = path && path.length <= MAX_ENDPOINT_LENGTH && URL.parse(path)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    return null
  }
  const endpoint = `${parsed.origin}${parsed.pathname}`
  return endpoint.length <= MAX_ENDPOINT_LENGTH ? endpoint : null
}

// Chromium already canonicalizes form and navigation URLs. Never parse a potentially large GET query.
export function targetsPasswordAction(
  url: string | undefined,
  action: string | null | undefined
): boolean {
  if (!action || !url?.startsWith(action)) {
    return false
  }
  const next = url[action.length]
  return next === undefined || next === '?' || next === '#'
}

export function isSamePasswordFormKind(
  formKind: BrowserPasswordFormSummary['kind'],
  submittedKind: BrowserPasswordFormSummary['kind']
): boolean {
  if (formKind === 'username-only' || submittedKind === 'username-only') {
    return formKind === submittedKind
  }
  // A 2-password signup form classifies as 'signup' while filled with matching values and as
  // 'change' once cleared on re-render; keep those compatible while separating 'login'.
  return (formKind === 'login') === (submittedKind === 'login')
}

/** True when `form` is the same credential form as `submitted`, even after a re-render or reload. */
export function isSameBrowserPasswordForm(
  form: BrowserPasswordFormSummary,
  submitted: BrowserPasswordFormSummary,
  options?: { matchSignature?: boolean; matchUnnamed?: boolean }
): boolean {
  const sameKind = isSamePasswordFormKind(form.kind, submitted.kind)
  if (
    options?.matchSignature !== false &&
    sameKind &&
    form.formSignature === submitted.formSignature
  ) {
    return true
  }
  // Only treat equal actions as a positive match so rotating retry paths still fall through to field names.
  if (
    form.action &&
    (form.action === submitted.action ||
      targetsPasswordAction(form.action, submitted.submitterAction))
  ) {
    // Allow a password step reloading back to its username step, while separating signup/change from login.
    return sameKind || form.kind === 'username-only'
  }
  if (!sameKind) {
    return false
  }
  if (
    form.passwordFieldName !== null &&
    form.passwordFieldName === submitted.passwordFieldName &&
    form.usernameFieldName === submitted.usernameFieldName
  ) {
    return true
  }
  if (options?.matchUnnamed === false) {
    return false
  }
  return (
    submitted.action === null &&
    form.action === null &&
    submitted.passwordFieldName === null &&
    form.passwordFieldName === null &&
    form.usernameFieldName === submitted.usernameFieldName &&
    form.kind !== 'username-only'
  )
}
