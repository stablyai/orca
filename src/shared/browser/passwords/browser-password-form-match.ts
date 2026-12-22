import type { BrowserPasswordFormSummary } from './browser-passwords-types'

export const SAME_DOCUMENT_SETTLE_MS = 6000

export function isSameBrowserPasswordForm(
  form: BrowserPasswordFormSummary,
  capture: BrowserPasswordFormSummary
): boolean {
  if (form.formSignature === capture.formSignature) {
    return true
  }
  if (form.action && form.action === capture.action) {
    return true
  }
  return (
    form.passwordFieldName !== null &&
    form.passwordFieldName === capture.passwordFieldName &&
    form.usernameFieldName === capture.usernameFieldName
  )
}
