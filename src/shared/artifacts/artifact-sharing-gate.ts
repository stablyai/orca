// Public artifact URLs require a user-granted capability; main/CLI/Settings share this gate.
import type { GlobalSettings } from '../settings/global-settings-types'

export const ARTIFACT_SHARING_DISABLED_CODE = 'artifact_sharing_disabled'

// Main cannot know the name paired Settings shows for it; the CLI names the host before reading a file.
export function artifactSharingDisabledError(host: string): {
  message: string
  nextSteps: string[]
} {
  return {
    message: `Publishing is off for ${host}.`,
    nextSteps: [
      `In Orca Settings > Artifacts, select ${host} and turn on "Allow publishing public artifact links".`,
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

  constructor() {
    const { message, nextSteps } = artifactSharingDisabledError('this host')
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

export function assertArtifactSharingAllowed(isEnabled: () => boolean): void {
  if (!isEnabled()) {
    throw new ArtifactSharingDisabledError()
  }
}
