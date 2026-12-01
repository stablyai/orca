import { createHash } from 'node:crypto'
import { parseOrigin } from '../saelix-connect/discovery-url'
import { isMiotsuInstallationId } from './miotsu-identity'
import type { MiotsuCredentialKey } from './miotsu-credential-types'

export const MIOTSU_DEFAULT_ACCOUNT = 'default'
const MAX_ACCOUNT_LENGTH = 128

/** A blank account is the single default credential for an installation. */
export function normalizeMiotsuAccount(account?: string | null): string {
  const value = (account ?? MIOTSU_DEFAULT_ACCOUNT).trim().normalize('NFC')
  if (value.length === 0) {
    throw new TypeError('A Miotsu account label cannot be blank')
  }
  if (value.length > MAX_ACCOUNT_LENGTH) {
    throw new TypeError(`A Miotsu account label is at most ${MAX_ACCOUNT_LENGTH} characters`)
  }
  if (/[\p{Cc}]/u.test(value)) {
    throw new TypeError('A Miotsu account label cannot contain control characters')
  }
  return value
}

export function miotsuCredentialKey(
  installationId: string,
  apiOrigin: string,
  account?: string | null
): MiotsuCredentialKey {
  if (!isMiotsuInstallationId(installationId)) {
    throw new TypeError('A Miotsu credential key needs a canonical installation id')
  }
  const normalizedOrigin = parseOrigin(apiOrigin)
  if (normalizedOrigin === null) {
    throw new TypeError(`Invalid Miotsu API origin: ${apiOrigin}`)
  }
  return {
    installationId,
    apiOrigin: normalizedOrigin,
    account: normalizeMiotsuAccount(account)
  }
}

/** The file name for one credential; the plaintext key never becomes a path. */
export function miotsuCredentialFileId(key: MiotsuCredentialKey): string {
  return createHash('sha256')
    .update(`${key.installationId}\u0000${key.apiOrigin}\u0000${key.account}`)
    .digest('base64url')
}

export function sameMiotsuCredentialKey(
  left: MiotsuCredentialKey,
  right: MiotsuCredentialKey
): boolean {
  return (
    left.installationId === right.installationId &&
    left.apiOrigin === right.apiOrigin &&
    left.account === right.account
  )
}
