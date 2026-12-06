/** The WSL hosts switch. The key keeps its Experimental-era name so older peers and rollbacks read it. */
export type WslHostsSetting = {
  /** On by default; false is the user's kill switch for new WSL-host work. */
  experimentalWslHosts?: boolean
  /** One-shot guard for the default-on rollout: a saved false from the old
   *  default flips on once; later explicit false sticks. */
  experimentalWslHostsDefaultedOn?: boolean
}

/**
 * Windows-drive Git repos of WSL-runtime projects that predate the rollout, recorded once at load
 * (unset means not yet recorded). The Git router leaves them alone, so they keep the pre-rollout
 * split — worktree commands in WSL, the rest on Windows — until the user picks a route on the Git row.
 * Repo ids, since loading can re-key a project.
 */
export type WslDriveLegacyGitSetting = {
  wslDriveLegacyGitRepoIds?: string[]
}

export function isWslDriveLegacyGitRepo(
  settings: WslDriveLegacyGitSetting | null | undefined,
  repoId: string
): boolean {
  const ids = settings?.wslDriveLegacyGitRepoIds
  return Array.isArray(ids) && ids.includes(repoId)
}

/** Fresh profiles start past both one-shot rollouts, so nothing in them is read as pre-rollout. */
export function freshProfileWslSettings(): Required<WslDriveLegacyGitSetting> & {
  localWindowsRuntimeDefault: { kind: 'windows-host' }
  experimentalWslHostsDefaultedOn: true
} {
  return {
    localWindowsRuntimeDefault: { kind: 'windows-host' },
    experimentalWslHostsDefaultedOn: true,
    wslDriveLegacyGitRepoIds: []
  }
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
