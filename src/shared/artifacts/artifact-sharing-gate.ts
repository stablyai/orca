// Public artifact URLs require a user-granted capability; main/CLI/Settings share this gate.
import type { GlobalSettings } from '../settings/global-settings-types'

export const ARTIFACT_SHARING_DISABLED_CODE = 'artifact_sharing_disabled'

/** Names a headless server and the Settings step there; null (a desktop) keeps the device-wide wording. */
export function artifactSharingDisabledError(server: string | null): {
  message: string
  nextSteps: string[]
} {
  if (server === null) {
    return {
      // The gate has no caller identity and also denies human CLI sharing; wording must describe device-wide permission.
      message:
        'Publishing artifacts is off for this device. Nothing running here — agents or the orca CLI — can mint public artifact links until you allow it.',
      nextSteps: [
        'Open Settings → Artifacts in the Quibo desktop app on this device.',
        'Turn on "Allow publishing public artifact links".',
        'Run the share command again.'
      ]
    }
  }
  return {
    message: `Publishing is off for ${server}.`,
    nextSteps: [
      `In Quibo Settings > Artifacts, select ${server} and turn on "Allow publishing public artifact links".`,
      'Run the command again.'
    ]
  }
}

export const ARTIFACT_SHARING_TEAM_BLOCKED_MESSAGE =
  "Your team doesn't allow publishing artifacts. Ask a team admin to change this."

export class ArtifactSharingBlockedByTeamError extends Error {
  readonly code = ARTIFACT_SHARING_DISABLED_CODE

  constructor() {
    super(ARTIFACT_SHARING_TEAM_BLOCKED_MESSAGE)
    this.name = 'ArtifactSharingBlockedByTeamError'
  }
}

export class ArtifactSharingDisabledError extends Error {
  readonly code = ARTIFACT_SHARING_DISABLED_CODE
  readonly data: { nextSteps: string[] }

  constructor(server: string | null) {
    const { message, nextSteps } = artifactSharingDisabledError(server)
    super(message)
    this.data = { nextSteps }
    this.name = 'ArtifactSharingDisabledError'
  }
}

/** Only explicit `true` grants: new profiles store it from defaults; absent or `false` denies. */
export function isArtifactSharingEnabled(
  settings: Pick<GlobalSettings, 'artifactSharingEnabled'> | null | undefined
): boolean {
  return settings?.artifactSharingEnabled === true
}

export function assertArtifactSharingAllowed(
  isEnabled: () => boolean,
  server: string | null
): void {
  if (!isEnabled()) {
    throw new ArtifactSharingDisabledError(server)
  }
}
