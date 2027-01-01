/**
 * What converting a UNC Windows-drive project to its drive path does with each saved field;
 * src/main/wsl/filesystem/wsl-drive-unc-state-rewrite.ts applies it.
 */
import type { PersistedState } from '../orca-profiles/persisted-state-types'

type Disposition =
  /** Every identity string in it is re-keyed. */
  | 'rewrite'
  /** Names no local project folder, or another host's. */
  | 'keep'
  /** Only the record keys and `childWorkspaceKey` are re-keyed; the rest names another store. */
  | 'rewrite-child-key'

/** A new field fails to compile until it has a disposition. */
export const WSL_DRIVE_UNC_STATE_DISPOSITIONS = {
  schemaVersion: 'keep',
  repos: 'rewrite',
  projects: 'rewrite',
  projectHostSetups: 'rewrite',
  projectGroups: 'rewrite',
  folderWorkspaces: 'rewrite',
  folderWorkspaceDiffComments: 'rewrite',
  sparsePresetsByRepo: 'rewrite',
  // Keyed by project id; no row names a folder.
  localTasksByProject: 'keep',
  retiredWorktreeNamesByRepo: 'keep',
  // Keyed by the new-worktree folder, which the converted project recomputes on Windows.
  retiredWorktreeNamesByNamespace: 'keep',
  mobileClientTabSelectionsByDeviceId: 'rewrite',
  worktreeMeta: 'rewrite',
  worktreeMetaByIdentity: 'rewrite',
  worktreeIdentityAliases: 'rewrite',
  worktreeLineageById: 'rewrite',
  workspaceLineageByChildKey: 'rewrite',
  crossStoreLineageByChildKey: 'rewrite-child-key',
  // Desktop-wide; a path here (the worktree folder) is not a project's.
  settings: 'keep',
  ui: 'rewrite',
  githubCache: 'keep',
  workspaceSession: 'rewrite',
  // Partitions of SSH and paired hosts; the local partition is `workspaceSession`.
  workspaceSessionsByHostId: 'keep',
  remoteLayoutSnapshots: 'keep',
  hostRepoCatalogSnapshots: 'keep',
  pairedPortForwards: 'keep',
  sshTargets: 'keep',
  sshTargetGenerationCounter: 'keep',
  deletedSshConfigAliases: 'keep',
  removedSshTargetTombstones: 'keep',
  sshRemotePtyLeases: 'keep',
  sshPtyConsumerRecoveries: 'keep',
  migrationUnsupportedPtyEntries: 'rewrite',
  legacyPaneKeyAliasEntries: 'rewrite',
  automations: 'rewrite',
  // Run history stays as it ran, beside its automation.
  automationRuns: 'keep',
  orcadMigrationImportReceipts: 'keep',
  orcadMigrationEvictedReceipts: 'keep',
  orcadMigrationStagedCatalogs: 'keep',
  onboarding: 'keep',
  featureInteractionTelemetryBuckets: 'keep',
  codexResetCreditAttemptLedger: 'keep',
  chatUiLaunchTipAudience: 'keep',
  // A bot's home is an Orca-owned folder, never a converted project.
  bots: 'keep',
  botsNewerAgents: 'keep',
  botsOverLimits: 'keep',
  botsUnreadable: 'keep',
  botOrder: 'keep',
  botShares: 'keep',
  botOfferDrafts: 'keep',
  botsPermissionDefaultMigrated: 'keep'
} as const satisfies Record<keyof PersistedState, Disposition>
