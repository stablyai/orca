// A host without Quibo cloud services predates them; refuse by name so clients can say so (#33593).
export const SHARING_UNAVAILABLE_ON_HOST_CODE = 'sharing_unavailable_on_host' as const

const FEATURE_ACTION = { artifacts: 'publish artifacts', skills: 'share skills' } as const
export type SharingFeature = keyof typeof FEATURE_ACTION

/** Older servers send their own text under this code, so the CLI rebuilds it with the host's name. */
export function sharingUnavailableOnHostError(
  feature: SharingFeature,
  host: string
): { message: string; nextSteps: string[] } {
  return {
    message: `${host} needs a newer Quibo to ${FEATURE_ACTION[feature]}.`,
    nextSteps: [`Update Quibo on ${host}.`]
  }
}

export class SharingUnavailableOnHostError extends Error {
  readonly code = SHARING_UNAVAILABLE_ON_HOST_CODE
  readonly data: { nextSteps: string[] }

  constructor(feature: SharingFeature) {
    const { message, nextSteps } = sharingUnavailableOnHostError(feature, 'This host')
    super(message)
    this.data = { nextSteps }
    this.name = 'SharingUnavailableOnHostError'
  }
}
