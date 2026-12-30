import { errorMessage } from '../errors/error-message'

export type IntegrationCredentialService =
  | 'Linear'
  | 'Jira'
  | 'Bitbucket'
  | 'Google'
  | 'Telegram'
  | 'Lark'
  | 'WeCom'
  | 'chat app'

export function credentialDecryptionMessage(service: IntegrationCredentialService): string {
  return `Could not decrypt saved ${service} credential. Approve Keychain access or reconnect ${service}.`
}

// IPC/RPC may preserve only error messages; detect the canonical decrypt-failure text.
export function isIntegrationCredentialDecryptionError(error: unknown): boolean {
  const message = errorMessage(error)
  return (
    message.includes(credentialDecryptionMessage('Linear')) ||
    message.includes(credentialDecryptionMessage('Jira')) ||
    message.includes(credentialDecryptionMessage('Bitbucket')) ||
    message.includes(credentialDecryptionMessage('Google')) ||
    message.includes(credentialDecryptionMessage('Telegram')) ||
    message.includes(credentialDecryptionMessage('Lark')) ||
    message.includes(credentialDecryptionMessage('WeCom')) ||
    message.includes(credentialDecryptionMessage('chat app'))
  )
}

export const LINEAR_AUTHENTICATION_ERROR = 'Linear authentication expired for this workspace.'

export function linearIssueReadFailureMessage(error: unknown): string {
  return isIntegrationCredentialDecryptionError(error)
    ? credentialDecryptionMessage('Linear')
    : 'Unable to load Linear issues. Try again.'
}
