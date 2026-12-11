import {
  MAX_MANAGED_OFFLINE_GRACE_HOURS,
  MAX_MANAGED_UPDATE_DELAY_DAYS,
  type OrcaManagedAuthGateState
} from './orca-managed-policy'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export function formatOrcaManagedPolicyError(
  input: Pick<OrcaManagedAuthGateState, 'error' | 'errorCode' | 'errorParams'>,
  t: Translate
): string | undefined {
  switch (input.errorCode) {
    case 'not-object':
      return t(
        'orcaProfiles.managedPolicy.errors.notObject',
        'Managed policy must be a JSON object or dictionary.'
      )
    case 'invalid-require-sign-in':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidRequireSignIn',
        'Invalid requireSignIn value in managed policy.'
      )
    case 'invalid-allowed-org-ids':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidAllowedOrgIds',
        'Invalid allowedOrgIds value in managed policy.'
      )
    case 'invalid-sso-domain-hint':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidSsoDomainHint',
        'Invalid ssoDomainHint value in managed policy.'
      )
    case 'invalid-offline-grace-hours':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidOfflineGraceHours',
        'offlineGraceHours must be an integer between 1 and {{max}}.',
        { max: input.errorParams?.max ?? MAX_MANAGED_OFFLINE_GRACE_HOURS }
      )
    case 'invalid-disable-telemetry':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidDisableTelemetry',
        'Invalid disableTelemetry value in managed policy.'
      )
    case 'allowed-org-ids-without-sign-in':
      return t(
        'orcaProfiles.managedPolicy.errors.allowedOrgIdsWithoutSignIn',
        'allowedOrgIds cannot be set when requireSignIn is false.'
      )
    case 'invalid-disable-updates':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidDisableUpdates',
        'Invalid disableUpdates value in managed policy.'
      )
    case 'invalid-update-channel':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidUpdateChannel',
        'updateChannel must be "stable" or "rc".'
      )
    case 'invalid-minimum-version':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidMinimumVersion',
        'Invalid minimumVersion value in managed policy.'
      )
    case 'invalid-update-delay-days':
      return t(
        'orcaProfiles.managedPolicy.errors.invalidUpdateDelayDays',
        'updateDelayDays must be an integer between 0 and {{max}}.',
        { max: input.errorParams?.max ?? MAX_MANAGED_UPDATE_DELAY_DAYS }
      )
    case undefined:
      break
  }
  // No code, or one from a newer host: keep the English.
  return input.error
}
