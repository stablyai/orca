import { MAX_BROWSER_PASSWORD_CAPTURE_LENGTH as MAX_SECRET_TEXT } from './browser-passwords-types'
import type {
  BrowserPasswordFillResult,
  BrowserPasswordFormKind,
  BrowserPasswordFormSummary,
  BrowserPasswordGuestCapture,
  BrowserPasswordGuestFieldFocused,
  BrowserPasswordGuestRect,
  BrowserPasswordGuestSubmitted
} from './browser-passwords-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isFiniteNumber } from '#shared/validation/finite-number'

// Why every guest payload is re-checked here: the preload runs in a page process that page code
// may have compromised, so main treats its messages as untrusted input.

const FORM_KINDS: readonly string[] = [
  'login',
  'signup',
  'change',
  'username-only'
] satisfies BrowserPasswordFormKind[]
const MAX_SHORT_TEXT = 2048
const MAX_FORMS = 50

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

function isOptionalText(value: unknown, max: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= max)
}

function isFormKind(value: unknown): value is BrowserPasswordFormKind {
  return typeof value === 'string' && FORM_KINDS.includes(value)
}

function readRect(value: unknown): BrowserPasswordGuestRect | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { x, y, width, height } = value
  return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(width) && isFiniteNumber(height)
    ? { x, y, width, height }
    : null
}

export function readBrowserPasswordFormSummary(value: unknown): BrowserPasswordFormSummary | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { formSignature, kind, usernameFieldName, passwordFieldName, action } = value
  if (
    !isText(formSignature, MAX_SHORT_TEXT) ||
    !isFormKind(kind) ||
    !isOptionalText(usernameFieldName, MAX_SHORT_TEXT) ||
    !isOptionalText(passwordFieldName, MAX_SHORT_TEXT) ||
    !isOptionalText(action, MAX_SHORT_TEXT)
  ) {
    return null
  }
  return {
    formSignature,
    kind,
    usernameFieldName,
    passwordFieldName,
    action
  }
}

export function readBrowserPasswordFormSummaries(
  value: unknown
): BrowserPasswordFormSummary[] | null {
  if (!isPlainRecord(value) || !Array.isArray(value.forms) || value.forms.length > MAX_FORMS) {
    return null
  }
  const forms = value.forms.map(readBrowserPasswordFormSummary)
  return forms.every((form) => form !== null) ? forms : null
}

export function readBrowserPasswordCapture(value: unknown): BrowserPasswordGuestCapture | null {
  const summary = readBrowserPasswordFormSummary(value)
  if (!summary || !isPlainRecord(value)) {
    return null
  }
  const { username, password, newPassword } = value
  if (
    !isOptionalText(username, MAX_SECRET_TEXT) ||
    !isOptionalText(password, MAX_SECRET_TEXT) ||
    !isOptionalText(newPassword, MAX_SECRET_TEXT)
  ) {
    return null
  }
  return {
    ...summary,
    username: username || null,
    password: password || null,
    newPassword: newPassword || null
  }
}

export function readBrowserPasswordNavigationInput(
  value: unknown
): { username: string | null; action: string | null; formSignature: string | null } | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { username, action, formSignature = null } = value
  return isOptionalText(username, MAX_SECRET_TEXT) &&
    isOptionalText(action, MAX_SHORT_TEXT) &&
    isOptionalText(formSignature, MAX_SHORT_TEXT)
    ? { username, action, formSignature: formSignature || null }
    : null
}

export function readBrowserPasswordSubmitted(value: unknown): BrowserPasswordGuestSubmitted | null {
  const capture = readBrowserPasswordCapture(value)
  if (!capture || !isPlainRecord(value)) {
    return null
  }
  const { source, submitterAction } = value
  if (
    (source !== 'submit' && source !== 'enter' && source !== 'button') ||
    (submitterAction !== undefined && !isOptionalText(submitterAction, MAX_SHORT_TEXT))
  ) {
    return null
  }
  return { ...capture, source, submitterAction }
}

export function readBrowserPasswordFieldFocused(
  value: unknown
): BrowserPasswordGuestFieldFocused | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { fieldToken, formSignature, role, viewportWidth } = value
  const rect = readRect(value.rect)
  if (
    !isText(fieldToken, MAX_SHORT_TEXT) ||
    !isText(formSignature, MAX_SHORT_TEXT) ||
    (role !== 'username' && role !== 'password' && role !== 'new-password') ||
    !isFiniteNumber(viewportWidth) ||
    !rect
  ) {
    return null
  }
  return { fieldToken, formSignature, role, rect, viewportWidth }
}

export function readBrowserPasswordToken(value: unknown, key: string): string | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const token = value[key]
  return isText(token, MAX_SHORT_TEXT) ? token : null
}

export function readBrowserPasswordPickedUsername(
  value: unknown
): { requestId: string; matches: boolean } | null {
  const requestId = readBrowserPasswordToken(value, 'requestId')
  return requestId && isPlainRecord(value) && typeof value.matches === 'boolean'
    ? { requestId, matches: value.matches }
    : null
}

export function readBrowserPasswordFillResult(value: unknown): BrowserPasswordFillResult | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { requestId, ok, reason } = value
  if (!isText(requestId, MAX_SHORT_TEXT) || typeof ok !== 'boolean') {
    return null
  }
  return reason === 'field-gone' ||
    reason === 'not-visible' ||
    reason === 'not-editable' ||
    reason === 'username-mismatch'
    ? { requestId, ok, reason }
    : { requestId, ok }
}
