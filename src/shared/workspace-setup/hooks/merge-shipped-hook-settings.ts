import type { WorkspaceHookOwner } from './workspace-hook-owner'
import type { ShippedRepoHookSettings } from '../orca-yaml-hook-types'
import { getDefaultRepoHookSettings } from '../repo-hook-settings-defaults'

/** One-shot merge for this create only; this host's own local setup script always wins over a client's. */
export function mergeShippedHookSettings<T extends WorkspaceHookOwner>(
  repo: T,
  shipped: ShippedRepoHookSettings | undefined
): T {
  if (
    !shipped?.scripts?.setup &&
    !shipped?.scripts?.archive &&
    !shipped?.setupRunPolicy &&
    !shipped?.commandSourcePolicy
  ) {
    return repo
  }
  if (repo.hookSettings?.scripts.setup?.trim()) {
    return repo
  }
  const defaults = getDefaultRepoHookSettings()
  return {
    ...repo,
    hookSettings: {
      ...defaults,
      ...repo.hookSettings,
      scripts: {
        setup: shipped.scripts?.setup?.trim()
          ? shipped.scripts.setup
          : (repo.hookSettings?.scripts.setup ?? defaults.scripts.setup),
        archive: shipped.scripts?.archive?.trim()
          ? shipped.scripts.archive
          : (repo.hookSettings?.scripts.archive ?? defaults.scripts.archive)
      },
      setupRunPolicy: repo.hookSettings?.setupRunPolicy ?? defaults.setupRunPolicy,
      ...(repo.hookSettings?.commandSourcePolicy
        ? { commandSourcePolicy: repo.hookSettings.commandSourcePolicy }
        : {})
    }
  }
}
