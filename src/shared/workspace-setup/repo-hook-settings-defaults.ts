import { DEFAULT_SETUP_AGENT_STARTUP_POLICY } from './setup-agent-startup-policy'
import type {
  HookSettingsChange,
  ImportedSetup,
  RepoHookSettings,
  SetupAgentStartupPolicy
} from './orca-yaml-hook-types'

export function getDefaultRepoHookSettings(): RepoHookSettings {
  return {
    mode: 'auto',
    setupRunPolicy: 'run-by-default',
    setupAgentStartupPolicy: DEFAULT_SETUP_AGENT_STARTUP_POLICY,
    scripts: {
      setup: '',
      archive: ''
    }
  }
}

export function getRepoSetupAgentStartupPolicy(repo?: {
  hookSettings?: Pick<RepoHookSettings, 'setupAgentStartupPolicy'>
}): SetupAgentStartupPolicy {
  return repo?.hookSettings?.setupAgentStartupPolicy ?? DEFAULT_SETUP_AGENT_STARTUP_POLICY
}

function applyImportedSetup(
  current: RepoHookSettings | undefined,
  imported: ImportedSetup
): RepoHookSettings {
  const defaults = getDefaultRepoHookSettings()
  return {
    ...defaults,
    ...current,
    // Why: leave local-only implicit so clearing the imported script falls back to orca.yaml.
    commandSourcePolicy:
      current?.commandSourcePolicy === 'local-only'
        ? 'local-only'
        : imported.hasSharedHooks
          ? 'run-both'
          : undefined,
    scripts: {
      ...defaults.scripts,
      ...current?.scripts,
      setup: imported.setup,
      devcontainerCommands: imported.devcontainerCommands,
      archive: imported.archive ?? current?.scripts?.archive ?? defaults.scripts.archive
    }
  }
}

function hasImportedSetup(saved: RepoHookSettings | undefined, imported: ImportedSetup): boolean {
  const imports = (settings: RepoHookSettings | undefined) =>
    JSON.stringify([
      settings?.commandSourcePolicy,
      settings?.scripts.setup,
      settings?.scripts.devcontainerCommands,
      settings?.scripts.archive
    ])
  return imports(saved) === imports(applyImportedSetup(saved, imported))
}

/** The whole hook settings with one change, as a host that only replaces them whole needs them. */
export function applyHookSettingsChange(
  saved: RepoHookSettings | undefined,
  change: HookSettingsChange
): RepoHookSettings {
  const defaults = getDefaultRepoHookSettings()
  const current = change.importedSetup ? applyImportedSetup(saved, change.importedSetup) : saved
  const { setupRunPolicy, setupAgentStartupPolicy, setupTrustPolicy, commandSourcePolicy } = change
  const scripts = { ...defaults.scripts, ...current?.scripts }
  if (change.setupScript !== undefined && change.setupScript !== scripts.setup) {
    scripts.setup = change.setupScript
    // They are the steps of the script this replaces.
    delete scripts.devcontainerCommands
  }
  scripts.archive = change.archiveScript ?? scripts.archive
  return {
    ...defaults,
    ...current,
    setupRunPolicy: setupRunPolicy ?? current?.setupRunPolicy ?? defaults.setupRunPolicy,
    ...(setupAgentStartupPolicy && { setupAgentStartupPolicy }),
    ...(setupTrustPolicy && { setupTrustPolicy }),
    ...(commandSourcePolicy && { commandSourcePolicy }),
    scripts
  }
}

/** Splits an update into its hook settings change, if any, and the fields saved as sent. */
export function takeHookSettingsChange<T extends HookSettingsChange>(
  updates: T
): { change: HookSettingsChange | null; rest: Omit<T, keyof HookSettingsChange> } {
  const {
    setupRunPolicy,
    setupAgentStartupPolicy,
    setupTrustPolicy,
    commandSourcePolicy,
    setupScript,
    archiveScript,
    importedSetup,
    ...rest
  } = updates
  const change = {
    setupRunPolicy,
    setupAgentStartupPolicy,
    setupTrustPolicy,
    commandSourcePolicy,
    setupScript,
    archiveScript,
    importedSetup
  }
  const changed = Object.values(change).some((value) => value !== undefined)
  return { change: changed ? change : null, rest }
}

export function hasHookSettingsChange(
  saved: RepoHookSettings | undefined,
  change: HookSettingsChange
): boolean {
  const { setupRunPolicy, setupAgentStartupPolicy, setupTrustPolicy, commandSourcePolicy } = change
  return (
    (setupRunPolicy === undefined || saved?.setupRunPolicy === setupRunPolicy) &&
    (setupAgentStartupPolicy === undefined ||
      saved?.setupAgentStartupPolicy === setupAgentStartupPolicy) &&
    (setupTrustPolicy === undefined || saved?.setupTrustPolicy === setupTrustPolicy) &&
    (commandSourcePolicy === undefined || saved?.commandSourcePolicy === commandSourcePolicy) &&
    (change.setupScript === undefined || saved?.scripts.setup === change.setupScript) &&
    (change.archiveScript === undefined || saved?.scripts.archive === change.archiveScript) &&
    (change.importedSetup === undefined || hasImportedSetup(saved, change.importedSetup))
  )
}

/** The repo's whole hook settings with a new startup policy, as repo.update replaces them. */
export function buildSetupAgentStartupHookSettings(
  current: RepoHookSettings | undefined,
  setupAgentStartupPolicy: SetupAgentStartupPolicy
): RepoHookSettings {
  return applyHookSettingsChange(current, { setupAgentStartupPolicy })
}
