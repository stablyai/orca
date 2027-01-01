import type { WorkspaceSessionPartitionId } from '../workspace-session/teammate-homes-session-partition'
import type {
  RemovedSshTargetTombstone,
  SshPtyConsumerRecovery,
  SshRemotePtyLease,
  SshTarget
} from '../remote-runtime/ssh/ssh-types'
import type { Automation } from '../automations/automation-definition'
import type { AutomationRun } from '../automations/history/automation-run'
import type { Bot } from '../bot-types'
import type { BotShareStore } from '../bots/sharing/bot-share-store'
import type { MigrationUnsupportedPtyEntry } from '../agent-status/contracts/agent-status-ipc-payload'
import type { FeatureInteractionTelemetryBucketState } from '../feature-education/interactions/feature-interactions'
import type { CodexResetCreditAttemptLedger } from '../agent-accounts/codex/codex-reset-credit-attempt-ledger'
import type { ChatUiLaunchTipAudience } from '../feature-education/chat-ui-launch-tip-audience'
import type { DiffComment } from '../file-review/diff-comment-types'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { WorkspaceKey } from '../workspace/identity/workspace-scope'
import type { GlobalSettings } from '../settings/global-settings-types'
import type { IssueInfo, PRInfo } from '../github/pull-requests/pull-request-types'
import type { OnboardingState } from '../onboarding/onboarding-state-types'
import type { PersistedUIState } from './persisted-ui-state-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { RemoteLayoutSnapshot } from '../remote-runtime/session-graph/remote-layout-snapshot'
import type { HostRepoCatalogSnapshot } from '../execution-host/host-repo-catalog-snapshot'
import type { PairedServerSavedPortForwards } from '../remote-runtime/host-catalog/paired-server-saved-port-forwards'
import type { Project, ProjectHostSetup } from '../project/project-types'
import type { Repo } from '../repository/repo-types'
import type { SparsePreset } from '../worktree/create-types'
import type { RetiredNameRegistry } from '../worktree/naming/retired-name-registry'
import type { WorkspaceLineage, WorktreeLineage } from '../worktree/lineage-types'
import type { WorktreeMeta } from '../worktree/meta-types'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import type { OrcadMigrationEvictedReceipt } from '../orcad-migration/orcad-migration-evicted-receipts'
import type {
  OrcadMigrationImportReceipt,
  OrcadMigrationStagedCatalog
} from '../orcad-migration/orcad-migration-manifest'

export type LegacyPaneKeyAliasEntry = {
  ptyId: string
  /** Physical pane key retained by the live process; name is persisted for compatibility (UUID keys after detach). */
  legacyPaneKey: string
  /** Current logical owner pane key. May belong to another tab after detach. */
  stablePaneKey: string
  updatedAt: number
}

/** Last tab selection a paired client made in a worktree; restores phone navigation across host restarts. */
export type PersistedMobileClientTabSelection = {
  activeTabId: string | null
  activeGroupId: string | null
  activeTabIdByGroupId: Readonly<Record<string, string>>
  /** Top-level tabs the client showed, most recent last. */
  recentTabIds?: string[]
  /** Epoch ms of this client's last explicit pick (comparison baseline even after replacement). */
  selectedAt?: number
  /** True when `activeTabId` was moved automatically by chat replacement, not explicitly picked. */
  selectedAtReplaced?: boolean
}

/** deviceId → worktreeId → selection. */
export type PersistedMobileClientTabSelections = Record<
  string,
  Record<string, PersistedMobileClientTabSelection>
>

export type PersistedState = {
  schemaVersion: number
  repos: Repo[]
  projects: Project[]
  projectHostSetups: ProjectHostSetup[]
  projectGroups: ProjectGroup[]
  folderWorkspaces: FolderWorkspace[]
  /** Keep folder review notes top-level: older normalizers strip nested fields but round-trip unknown top-level keys.
   * Write-only projection: load hydrates FolderWorkspace.diffComments and deletes this key from Store state;
   * only buildStateToSave produces it. Never read Store.state.folderWorkspaceDiffComments outside load. */
  folderWorkspaceDiffComments?: Record<string, DiffComment[]>
  /** Sparse-checkout presets keyed by repoId. */
  sparsePresetsByRepo: Record<string, SparsePreset[]>
  /** Never reuse issued workspace names: cwd-keyed agent state could leak from prior occupants. Keep compact watermark tiers
   * for each repo; deletion does not free names. Union repos sharing a cwd namespace and retain remote namespace tombstones. */
  retiredWorktreeNamesByRepo?: Record<string, RetiredNameRegistry>
  /** Compacted remote cwd tombstones outlive repo ids, so remove/re-add cannot reissue a path. */
  retiredWorktreeNamesByNamespace?: Record<string, RetiredNameRegistry>
  /** Per paired device last tab selection by worktree; keeps mobile navigation across host restarts. */
  mobileClientTabSelectionsByDeviceId?: PersistedMobileClientTabSelections
  worktreeMeta: Record<string, WorktreeMeta>
  /** Canonical host/instance metadata; optional for legacy profiles. */
  worktreeMetaByIdentity?: Record<string, WorktreeMeta>
  /** Host-qualified locator aliases to canonical identity keys. */
  worktreeIdentityAliases?: Record<string, string[]>
  worktreeLineageById: Record<string, WorktreeLineage>
  workspaceLineageByChildKey: Record<WorkspaceKey, WorkspaceLineage>
  /** Parents in other stores, as saved: entries this build can't read are kept, never trusted.
   * Separate so older builds' same-store cleanup never reads them; read through validCrossStoreLineage. */
  crossStoreLineageByChildKey?: Record<string, unknown>
  settings: GlobalSettings
  ui: PersistedUIState
  githubCache: {
    pr: Record<string, { data: PRInfo | null; fetchedAt: number }>
    issue: Record<string, { data: IssueInfo | null; fetchedAt: number }>
  }
  /** Legacy single-blob session, kept as the canonical 'local' host partition so an app downgrade still reads its workspace. */
  workspaceSession: WorkspaceSessionState
  /** Per-execution-host session partitions for non-'local' hosts (ssh:/runtime:); 'local' stays in workspaceSession so pre-partition builds keep working. */
  workspaceSessionsByHostId?: Partial<Record<WorkspaceSessionPartitionId, WorkspaceSessionState>>
  /** Paired server’s last display layout, keyed by environment and written only by the snapshot recorder;
   * separate from runtime:<env> partitions that older builds overwrite. */
  remoteLayoutSnapshots?: Record<string, RemoteLayoutSnapshot>
  /** WSL host's last project list, keyed by environment; display-only until the host answers again. */
  hostRepoCatalogSnapshots?: Record<string, HostRepoCatalogSnapshot>
  /** Paired servers' port forwards to this computer, keyed by environment; restored when each reconnects. */
  pairedPortForwards?: Record<string, PairedServerSavedPortForwards>
  sshTargets: SshTarget[]
  /** Highest SSH target registration generation issued; prevents identity reuse after rollback. */
  sshTargetGenerationCounter?: number
  /** SSH config aliases the user deleted; suppresses re-import from ~/.ssh/config so a deleted host doesn't reappear. */
  deletedSshConfigAliases: string[]
  /** Identity records for removed SSH targets so a re-added host can re-adopt workspaces orphaned on the old target id. */
  removedSshTargetTombstones?: RemovedSshTargetTombstone[]
  sshRemotePtyLeases: SshRemotePtyLease[]
  /** Main-owned authenticated relay recovery records; never expose through renderer settings APIs. */
  sshPtyConsumerRecoveries?: SshPtyConsumerRecovery[]
  migrationUnsupportedPtyEntries: MigrationUnsupportedPtyEntry[]
  legacyPaneKeyAliasEntries: LegacyPaneKeyAliasEntry[]
  automations: Automation[]
  automationRuns: AutomationRun[]
  /** Absent until the first bot is created, so profiles without bots save unchanged. */
  bots?: Bot[]
  /** Bots on agents an older build cannot read, kept apart so a rollback's save leaves them be. */
  botsNewerAgents?: Bot[]
  /** Bots with a list longer than older builds read, under a key none of them knows. */
  botsOverLimits?: Bot[]
  /** Original records that failed validation. Only a later successful parse can make them live. */
  botsUnreadable?: unknown[]
  /** Ids of `bots`, `botsNewerAgents` and `botsOverLimits` in the order saved, which the lists alone lose. */
  botOrder?: string[]
  /** Each agent's shares by agent id, kept off its record (`bot-share-store.ts`). */
  botShares?: BotShareStore
  /** Legacy forced 'ask' defaults have been removed; preserve later explicit overrides. */
  botsPermissionDefaultMigrated?: true
  botOfferDrafts?: Record<string, Bot>
  /** Catalogs an orcad imported, so a retried commit returns the same receipt. */
  orcadMigrationImportReceipts?: OrcadMigrationImportReceipt[]
  /** Commits whose full receipt aged out of the list above; still answered as committed. */
  orcadMigrationEvictedReceipts?: OrcadMigrationEvictedReceipt[]
  /** Catalogs staged on an orcad and not yet committed or aborted. */
  orcadMigrationStagedCatalogs?: OrcadMigrationStagedCatalog[]
  onboarding: OnboardingState
  /** Main-owned telemetry de-dupe marker; never exposed through PersistedUIState. */
  featureInteractionTelemetryBuckets?: FeatureInteractionTelemetryBucketState
  /** Main-owned reset mutation journal. Never expose this through renderer settings APIs. */
  codexResetCreditAttemptLedger?: CodexResetCreditAttemptLedger
  /** Main-owned, decided once on the first load of the upgrade; never derived from live settings. */
  chatUiLaunchTipAudience?: ChatUiLaunchTipAudience
}
