import type { BrowserPasswordFormSummary } from './browser-passwords-types'

// Proton's rule: a form still on screen this long after submit means the login failed.
export const BROWSER_PASSWORD_SAME_DOCUMENT_FAILURE_MS = 6000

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

export function actionEndpointOf(action: string): string {
  try {
    const url = new URL(action)
    return `${url.origin}${url.pathname}`
  } catch {
    return action
  }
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
  if (form.action && submitted.action) {
    if (form.action === submitted.action) {
      // Allow a password step reloading back to its username step on the same action, while
      // keeping signup/change transitions distinct from login.
      return sameKind || form.kind === 'username-only'
    }
    // Distinct endpoints (ignoring rotated query params like ?session_code= or ?error=1) are different forms.
    if (actionEndpointOf(form.action) !== actionEndpointOf(submitted.action)) {
      return false
    }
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
