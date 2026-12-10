/** Exhaustive state dispositions for local WSL project moves. Typed stores are compile-checked; tests census localStorage/SQLite. Sibling tables cover UI, storage and out-of-store state.
 * Item numbers refer to docs/design/wsl-via-orcad-lossless-mover.md §2. */
import type { PersistedState } from '../orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'

export type WslMoveDisposition =
  /** Carried in the migration manifest; the path stage rewrites UNC to Linux. */
  | 'move'
  /** Desktop-side state rewritten in place after commit; the desktop stays its owner. */
  | 'rewrite-desktop'
  /** Rebuilt by the destination from moved state; the projection compares its inputs instead. */
  | 'rederive'
  /** A binding to a live PTY. Terminals restart on the host (quiesce and restore), so it drops. */
  | 'drop-pty-binding'
  /** Blocks the move while non-empty for the scope; nothing to carry once the gate passes. */
  | 'gate'
  /** Not tied to the project's host, or the same bytes serve both sides. */
  | 'not-applicable'
  /** A container whose fields have their own table below. */
  | 'per-field'

export type WslMoveFieldDisposition = {
  disposition: WslMoveDisposition
  item: number
  /** The desktop also keeps and rewrites its own copy (worktree ids, owner host). */
  rewriteDesktopCopy?: true
  /** Not in today's SSH manifest; D1b adds a capability-gated section for it. */
  newManifestSection?: true
  note?: string
}

export const moveDisposition = (
  item: number,
  extra: Omit<WslMoveFieldDisposition, 'disposition' | 'item'> = {}
) => ({ disposition: 'move', item, ...extra }) as const
export const notApplicableDisposition = (item: number, note?: string) =>
  ({ disposition: 'not-applicable', item, ...(note ? { note } : {}) }) as const

export const PERSISTED_STATE_DISPOSITIONS = {
  schemaVersion: notApplicableDisposition(62),
  repos: moveDisposition(1),
  projects: moveDisposition(3),
  projectHostSetups: { disposition: 'rederive', item: 4 },
  projectGroups: moveDisposition(5),
  folderWorkspaces: moveDisposition(6),
  // TODO: recreate (same id) or report memberships whose collection the destination lacks.
  collections: notApplicableDisposition(
    62,
    'Desktop-global catalog; memberships ride in worktreeMeta.collectionIds.'
  ),
  folderWorkspaceDiffComments: moveDisposition(7, {
    note: 'Rides in folderWorkspaces[].diffComments, its in-memory home (verified).'
  }),
  sparsePresetsByRepo: moveDisposition(8),
  retiredWorktreeNamesByRepo: moveDisposition(9),
  retiredWorktreeNamesByNamespace: moveDisposition(10, {
    note: 'Local repos do write `local:<probe path>` keys; recompute for the Linux probe path, never string-map.'
  }),
  mobileClientTabSelectionsByDeviceId: moveDisposition(37),
  worktreeMeta: moveDisposition(11),
  worktreeMetaByIdentity: moveDisposition(15, {
    note: 'Readers prefer the identity row, and some rows exist only there: the effective metadata moves.'
  }),
  worktreeIdentityAliases: {
    disposition: 'rederive',
    item: 15,
    note: 'The destination mints its own canonical identities for the moved metadata.'
  },
  worktreeLineageById: moveDisposition(16),
  workspaceLineageByChildKey: moveDisposition(17),
  crossStoreLineageByChildKey: moveDisposition(17, {
    note: 'Moves with its child; the parent names another store and is never rewritten.'
  }),
  settings: notApplicableDisposition(62, 'Desktop-global; see SETTINGS_KEYS_NAMING_A_PATH.'),
  ui: { disposition: 'per-field', item: 38 },
  githubCache: notApplicableDisposition(21, 'Cache keyed by repoId, which the move keeps.'),
  workspaceSession: { disposition: 'per-field', item: 22 },
  workspaceSessionsByHostId: {
    disposition: 'rewrite-desktop',
    item: 22,
    note: "The desktop seeds the WSL host's session from the moved 'local' rows; the teammates' partition stays with the Homes."
  },
  remoteLayoutSnapshots: {
    disposition: 'rederive',
    item: 47,
    note: "Rebuilt from the host's first tab stream; the seeded workspaceSessionsByHostId gives first paint."
  },
  hostRepoCatalogSnapshots: {
    disposition: 'rederive',
    item: 47,
    note: "Rebuilt from the host's next project list; it caches only that answer."
  },
  pairedPortForwards: notApplicableDisposition(
    62,
    'Forwards to this computer from paired servers.'
  ),
  sshTargets: notApplicableDisposition(62),
  sshTargetGenerationCounter: notApplicableDisposition(62),
  deletedSshConfigAliases: notApplicableDisposition(62),
  removedSshTargetTombstones: notApplicableDisposition(62),
  sshRemotePtyLeases: notApplicableDisposition(60),
  sshPtyConsumerRecoveries: notApplicableDisposition(60),
  migrationUnsupportedPtyEntries: { disposition: 'gate', item: 20 },
  legacyPaneKeyAliasEntries: { disposition: 'gate', item: 20 },
  automations: moveDisposition(18, {
    note: "The host runs the moved copy; the desktop's turns off after commit (local-automations), and undo gives it the host's state."
  }),
  automationRuns: moveDisposition(19, {
    note: "An in-flight run in scope blocks the move. The desktop's history stays as written, beside its automation."
  }),
  bots: notApplicableDisposition(
    62,
    "A bot's hidden project group is never offered for a move; the bot stays with its host."
  ),
  botsNewerAgents: notApplicableDisposition(62, 'Bots on newer agents; same as bots.'),
  botOrder: notApplicableDisposition(62, 'Bot order; same as bots.'),
  botShares: notApplicableDisposition(62, "Each bot's shares; same as bots."),
  botOfferDrafts: notApplicableDisposition(
    62,
    'Bot offer reservations and receipts belong to their host.'
  ),
  botsPermissionDefaultMigrated: notApplicableDisposition(
    62,
    'A one-time migration marker for bots.'
  ),
  orcadMigrationImportReceipts: notApplicableDisposition(67, 'Mover-owned.'),
  orcadMigrationEvictedReceipts: notApplicableDisposition(67, 'Mover-owned.'),
  orcadMigrationStagedCatalogs: notApplicableDisposition(68, 'Mover-owned.'),
  onboarding: notApplicableDisposition(62),
  featureInteractionTelemetryBuckets: notApplicableDisposition(62),
  codexResetCreditAttemptLedger: notApplicableDisposition(62),
  chatUiLaunchTipAudience: notApplicableDisposition(62)
} as const satisfies Record<keyof PersistedState, WslMoveFieldDisposition>

export const WORKSPACE_SESSION_DISPOSITIONS = {
  activeRepoId: notApplicableDisposition(32, 'repoId is kept.'),
  activeWorktreeId: moveDisposition(32, { rewriteDesktopCopy: true }),
  activeWorkspaceExecutionHostId: {
    disposition: 'rewrite-desktop',
    item: 32,
    note: "'local' becomes the WSL host for a moved focus."
  },
  activeTabId: notApplicableDisposition(32, 'Tab ids are kept.'),
  browserUrlHistory: notApplicableDisposition(31),
  workspaceDocHistory: moveDisposition(30),
  activeConnectionIdsAtShutdown: notApplicableDisposition(60),
  clientHostedBrowserCloseIntentsByEnvironment: moveDisposition(29),
  pairedTerminalTabCloseIntentsByEnvironment: notApplicableDisposition(
    60,
    'Closes owed to a paired runtime host, not to a local or WSL project.'
  ),
  tabsByWorktree: moveDisposition(22),
  openFilesByWorktree: moveDisposition(26),
  activeFileIdByWorktree: moveDisposition(27),
  activeBrowserTabIdByWorktree: moveDisposition(29),
  activeTabTypeByWorktree: moveDisposition(27),
  activeTabIdByWorktree: moveDisposition(27),
  browserTabsByWorktree: moveDisposition(29),
  clientHostedBrowserPagesByWorktree: moveDisposition(29),
  unifiedTabs: moveDisposition(27),
  tabGroups: moveDisposition(27),
  tabGroupLayouts: moveDisposition(27),
  activeGroupIdByWorktree: moveDisposition(27),
  lastVisitedAtByWorktreeId: moveDisposition(32),
  tabListChangedAtByWorktree: moveDisposition(32),
  defaultTerminalTabsAppliedByWorktreeId: moveDisposition(32),
  activeWorkspaceKey: moveDisposition(32, { rewriteDesktopCopy: true }),
  activeWorktreeIdsOnShutdown: moveDisposition(32),
  terminalLayoutsByTabId: moveDisposition(23),
  localOnlyScrollbackByTabId: moveDisposition(25, { newManifestSection: true }),
  remoteSessionIdsByTabId: { disposition: 'drop-pty-binding', item: 36 },
  desktopRelayOwnerByTabId: { disposition: 'drop-pty-binding', item: 36 },
  desktopRelayAdoptionVersion: { disposition: 'drop-pty-binding', item: 36 },
  browserPagesByWorkspace: moveDisposition(29),
  markdownFrontmatterVisible: moveDisposition(28, {
    rewriteDesktopCopy: true,
    note: 'Keyed by a UNC file id; host-session-seed re-keys this desktop copy to the host file.'
  }),
  sleepingAgentSessionsByPaneKey: moveDisposition(33),
  terminalPtyIncarnationsByPaneKey: {
    disposition: 'drop-pty-binding',
    item: 36
  },
  terminalTopologyRevisionByRepoId: { disposition: 'rederive', item: 35 },
  terminalSurfaceTombstonesByPaneKey: moveDisposition(34),
  closedTerminalTabTombstonesByTabId: moveDisposition(34, {
    rewriteDesktopCopy: true,
    note: 'Laid over the host partition by host-session-seed, with the host worktree id.'
  }),
  // Names terminals of the host the project leaves, as the incarnation map does.
  closedTerminalPanesByPaneKey: { disposition: 'drop-pty-binding', item: 36 }
} as const satisfies Record<keyof WorkspaceSessionState, WslMoveFieldDisposition>

/** Nested PTY bindings dropped wherever they appear in moved session rows (item 36). */
export const WSL_MOVE_DROPPED_PTY_BINDING_KEYS = ['ptyId', 'ptyIdsByLeafId'] as const
