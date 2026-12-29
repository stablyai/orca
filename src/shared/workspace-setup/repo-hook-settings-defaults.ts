import { DEFAULT_SETUP_AGENT_STARTUP_POLICY } from './setup-agent-startup-policy'
import type {
  RepoHookSettings,
  RepoHookSettingsChanges,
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

/** The repo's whole hook settings with a new startup policy, as repo.update replaces them. */
export function buildSetupAgentStartupHookSettings(
  current: RepoHookSettings | undefined,
  setupAgentStartupPolicy: SetupAgentStartupPolicy
): RepoHookSettings {
  return applyHookSettingsChanges(current, { setupAgentStartupPolicy })
}

export function applyHookSettingsChanges(
  current: RepoHookSettings | undefined,
  { setup, archive, ...policies }: RepoHookSettingsChanges
): RepoHookSettings {
  const defaults = getDefaultRepoHookSettings()
  const { devcontainerCommands, ...scripts } = { ...defaults.scripts, ...current?.scripts }
  return {
    ...defaults,
    ...current,
    setupRunPolicy: current?.setupRunPolicy ?? defaults.setupRunPolicy,
    ...policies,
    scripts: {
      ...scripts,
      // Imported commands belong to the script they came with.
      ...(setup === undefined ? devcontainerCommands && { devcontainerCommands } : { setup }),
      ...(archive === undefined ? {} : { archive })
    }
  }
}
