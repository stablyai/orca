import type { WorkspaceHookOwner } from './workspace-hook-owner'
import type { ShippedRepoHookSettings } from '../orca-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from './hook-command-source-policy'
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
      ...(shipped.setupRunPolicy ? { setupRunPolicy: shipped.setupRunPolicy } : {}),
      // A shipped setup script is this host's only local one, so the client's effective policy
      // (unset resolves to local-only) must replace a host policy chosen for a repo without one.
      ...(shipped.scripts?.setup?.trim()
        ? {
            commandSourcePolicy: resolveHookCommandSourcePolicy(shipped.commandSourcePolicy, {
              hasLocalScript: true
            })
          }
        : shipped.commandSourcePolicy
          ? { commandSourcePolicy: shipped.commandSourcePolicy }
          : {})
    }
  }
}
