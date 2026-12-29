import { errorMessage } from '../errors/error-message'

export type IntegrationCredentialService =
  | 'Linear'
  | 'Jira'
  | 'Bitbucket'
  | 'Google'
  | 'Telegram'
  | 'Lark'

export function credentialDecryptionMessage(service: IntegrationCredentialService): string {
  return `Could not decrypt saved ${service} credential. Approve Keychain access or reconnect ${service}.`
}

/** Follows the sentence above, which older clients must still find to offer Reconnect. */
export const OTHER_COPY_QUALIFIER =
  ' If another copy of Orca saved it, Keychain approval will not help. Reconnecting may cause that copy to lose access.'

export const LINEAR_OTHER_COPY_MESSAGE =
  'Unable to read saved Linear login. Another copy of Orca may have saved it. Reconnect Linear; that copy may lose access.'

const LINEAR_DECRYPTION_MESSAGE = credentialDecryptionMessage('Linear')
const UNREADABLE_MESSAGES = [
  LINEAR_DECRYPTION_MESSAGE,
  LINEAR_OTHER_COPY_MESSAGE,
  ...(['Jira', 'Bitbucket', 'Google', 'Telegram', 'Lark'] as const).map(credentialDecryptionMessage)
]

// IPC/RPC may preserve only error messages; detect the canonical decrypt-failure text.
export function isIntegrationCredentialDecryptionError(error: unknown): boolean {
  const message = errorMessage(error)
  return UNREADABLE_MESSAGES.some((known) => message.includes(known))
}

/** Fixed text for an unreadable Linear login, dropping any wrapper; null for other errors. */
export function linearCredentialErrorMessage(error: unknown): string | null {
  const message = errorMessage(error)
  const start = message.indexOf(LINEAR_DECRYPTION_MESSAGE)
  if (start === -1) {
    return message.includes(LINEAR_OTHER_COPY_MESSAGE) ? LINEAR_OTHER_COPY_MESSAGE : null
  }
  return message.startsWith(OTHER_COPY_QUALIFIER, start + LINEAR_DECRYPTION_MESSAGE.length)
    ? LINEAR_OTHER_COPY_MESSAGE
    : LINEAR_DECRYPTION_MESSAGE
}

export const LINEAR_AUTHENTICATION_ERROR = 'Linear authentication expired for this workspace.'

export function linearIssueReadFailureMessage(error: unknown): string {
  return linearCredentialErrorMessage(error) ?? 'Unable to load Linear issues. Try again.'
}
