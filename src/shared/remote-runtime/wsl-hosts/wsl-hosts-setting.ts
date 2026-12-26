/** The WSL hosts switch. The key keeps its Experimental-era name so older peers and rollbacks read it. */
export type WslHostsSetting = {
  /** On by default; false is the user's kill switch for new WSL-host work. */
  experimentalWslHosts?: boolean
  /** One-shot guard for the default-on rollout: a saved false from the old
   *  default flips on once; later explicit false sticks. */
  experimentalWslHostsDefaultedOn?: boolean
}

/** Pre-rollout WSL-drive repos kept on stable's Git split (wsl-drive-legacy-git-projects.ts). */
export type WslDriveLegacyGitSetting = {
  wslDriveLegacyGitRepoIds?: readonly string[]
}

/** Dismissed heads-ups that a future update removes the `\\wsl.localhost` bridge, per distro and cohort (`distro:<key>:<cohort>`). */
export type WslBridgeRemovalNoticeSetting = {
  wslBridgeRemovalNoticesDismissed?: readonly string[]
}

/** Repos main added on Windows under a WSL default; the desktop tells the user once, then drops the id. */
export type WslRuntimeRetiredNoticeSetting = {
  wslRuntimeRetiredNoticeRepoIds?: readonly string[]
}

export function isWslDriveLegacyGitRepo(
  settings: WslDriveLegacyGitSetting | null | undefined,
  repoId: string
): boolean {
  const ids = settings?.wslDriveLegacyGitRepoIds
  return Array.isArray(ids) && ids.includes(repoId)
}

/** Whether the user's WSL hosts setting is on; only an explicit false turns it off. */
export function isWslHostsSettingOn(settings: WslHostsSetting | null | undefined): boolean {
  return !!settings && settings.experimentalWslHosts !== false
}

export function normalizeWslHostsDefaultOn(
  settings: WslHostsSetting | undefined
): Required<WslHostsSetting> {
  return {
    // Every profile persisted the old false default, so pre-rollout false is not an opt-out.
    experimentalWslHosts:
      settings?.experimentalWslHostsDefaultedOn === true
        ? settings.experimentalWslHosts !== false
        : true,
    experimentalWslHostsDefaultedOn: true
  }
}
