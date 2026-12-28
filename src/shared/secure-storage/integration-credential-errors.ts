import { errorMessage } from '../errors/error-message'

const INTEGRATION_CREDENTIAL_SERVICES = [
  'Linear',
  'Jira',
  'Bitbucket',
  'Google',
  'Telegram',
  'Lark'
] as const

export type IntegrationCredentialService = (typeof INTEGRATION_CREDENTIAL_SERVICES)[number]

export function credentialDecryptionMessage(service: IntegrationCredentialService): string {
  return `Could not decrypt saved ${service} credential. Approve Keychain access or reconnect ${service}.`
}

/** The desktop app and a headless server share ~/.orca but cannot open each other's sealed files. */
export function credentialSealedElsewhereMessage(service: IntegrationCredentialService): string {
  return `The ${service} credential was saved by another Orca app on this computer, which this one cannot read. Reconnect ${service} to use it here; the other app may then need to reconnect.`
}

/** The canonical unreadable-credential text inside `error`; IPC/RPC may preserve only messages. */
export function integrationCredentialErrorMessage(error: unknown): string | null {
  const message = errorMessage(error)
  return (
    INTEGRATION_CREDENTIAL_SERVICES.flatMap((service) => [
      credentialDecryptionMessage(service),
      credentialSealedElsewhereMessage(service)
    ]).find((known) => message.includes(known)) ?? null
  )
}

/** Only the another-app text, for views that show their own wording for other unreadable logins. */
export function integrationCredentialSealedElsewhereMessage(error: unknown): string | null {
  const message = errorMessage(error)
  return (
    INTEGRATION_CREDENTIAL_SERVICES.map(credentialSealedElsewhereMessage).find((known) =>
      message.includes(known)
    ) ?? null
  )
}

export function isIntegrationCredentialDecryptionError(error: unknown): boolean {
  return integrationCredentialErrorMessage(error) !== null
}

export const LINEAR_AUTHENTICATION_ERROR = 'Linear authentication expired for this workspace.'

export function linearIssueReadFailureMessage(error: unknown): string {
  return integrationCredentialErrorMessage(error) ?? 'Unable to load Linear issues. Try again.'
}
