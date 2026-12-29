export const LEGACY_JOURNAL_RETIREMENT_CLIENT_CAPABILITY = 'legacyJournalRetirementRelay'
export const LEGACY_JOURNAL_DELETE_DIAGNOSTICS_CAPABILITY = 'legacyJournalDeleteDiagnostics'
export const LEGACY_JOURNAL_HOST_VERSION_CAPABILITY = 'legacyJournalHostVersion'
export const LEGACY_JOURNAL_RETIREMENT_AVAILABLE = 'legacyJournalRetirementAvailable'
export const CLAIM_LEGACY_JOURNAL_RETIREMENT = 'runtime.clientEvents.claimLegacyJournalRetirement'

export type LegacyJournalRetirementClaimParams = {
  consumer: string
  notAccepting?: true | number
  result?: { receipt: string; accepted: boolean }
}
