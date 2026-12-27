import type { HostOwnedSettingKey } from './host-owned-settings'

/** These limit what agents and the CLI may do, so only a person at a paired Orca desktop app may change them. */
export const PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS: readonly HostOwnedSettingKey[] = [
  // Sharing shell history can expose commands from other workspaces.
  'terminalScopeHistoryByWorktree',
  'codexTerminalServerIsolation',
  'artifactSharingEnabled',
  'agentSkillSharingEnabled',
  'nestedWorkerMaxDepth',
  'orchestrationWorkerAutoReleaseEnabled',
  // Lets an agent allow a worker's permission prompt, so no agent, CLI, phone or browser may turn it on.
  'orchestrationCoordinatorApprovalsEnabled',
  // Allows jj writes on the host; a person turns it on, not an agent or the CLI.
  'experimentalJujutsu'
]
