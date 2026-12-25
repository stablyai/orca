/** Integrations whose account Settings reads from, and changes on, the host its picker names.
 *  A host lists each one beside its settings in `hostSettingWrites` once it checks who asks for a
 *  credential change, so one cached answer per host says what Settings may offer there. */
export const HOST_OWNED_INTEGRATIONS = ['linear', 'jira', 'bitbucket', 'itsaplan'] as const
export type HostOwnedIntegration = (typeof HOST_OWNED_INTEGRATIONS)[number]

/** False for an older host, which would change the credential without checking who asked. */
export function hostAcceptsIntegrationWrite(
  settings: Readonly<Record<string, unknown>>,
  integration: HostOwnedIntegration
): boolean {
  const accepted = settings.hostSettingWrites
  return Array.isArray(accepted) && accepted.includes(integration)
}
