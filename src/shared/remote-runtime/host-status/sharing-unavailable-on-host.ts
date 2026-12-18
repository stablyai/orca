// A host without Orca cloud services predates them; refuse by name so clients can say so (#33593).
export const SHARING_UNAVAILABLE_ON_HOST_CODE = 'sharing_unavailable_on_host' as const

const FEATURE_ACTION = { artifacts: 'publish artifacts', skills: 'share skills' } as const

export class SharingUnavailableOnHostError extends Error {
  readonly code = SHARING_UNAVAILABLE_ON_HOST_CODE
  readonly data = { nextSteps: ['Update Orca on this host.'] }

  constructor(feature: keyof typeof FEATURE_ACTION) {
    super(`This host needs a newer Orca to ${FEATURE_ACTION[feature]}.`)
    this.name = 'SharingUnavailableOnHostError'
  }
}
