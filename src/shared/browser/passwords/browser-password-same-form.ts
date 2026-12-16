import type { BrowserPasswordFormSummary } from './browser-passwords-types'

/**
 * Whether `form` is the login form `submitted` came from. A form rendered again is a new element
 * with a new signature, so the same action, or the same password and username field names, also
 * count. Main and the guest preload share it, so they agree on when a login form came back.
 */
export function isSameForm(
  form: BrowserPasswordFormSummary,
  submitted: BrowserPasswordFormSummary
): boolean {
  if (form.formSignature === submitted.formSignature) {
    return true
  }
  if (form.action && form.action === submitted.action) {
    return true
  }
  return (
    form.passwordFieldName !== null &&
    form.passwordFieldName === submitted.passwordFieldName &&
    form.usernameFieldName === submitted.usernameFieldName
  )
}
