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
  const shippedSetup = shipped.scripts?.setup?.trim() ? shipped.scripts : undefined
  // A shipped policy only orders the shipped script; alone it would hide this host's orca.yaml setup.
  const commandSourcePolicy =
    repo.hookSettings?.commandSourcePolicy ??
    (shippedSetup ? shipped.commandSourcePolicy : undefined)
  return {
    ...repo,
    hookSettings: {
      ...defaults,
      ...repo.hookSettings,
      scripts: {
        setup: shippedSetup?.setup ?? repo.hookSettings?.scripts.setup ?? defaults.scripts.setup,
        ...(shippedSetup?.devcontainerCommands
          ? { devcontainerCommands: shippedSetup.devcontainerCommands }
          : {}),
        archive: shipped.scripts?.archive?.trim()
          ? shipped.scripts.archive
          : (repo.hookSettings?.scripts.archive ?? defaults.scripts.archive)
      },
      setupRunPolicy: repo.hookSettings?.setupRunPolicy ?? defaults.setupRunPolicy,
      ...(commandSourcePolicy ? { commandSourcePolicy } : {})
    }
  }
}
