import type { GlobalSettings } from '../settings/global-settings-types'
import type { PersistedUIState } from '../orca-profiles/persisted-ui-state-types'
import {
  moveDisposition,
  notApplicableDisposition,
  type WslMoveFieldDisposition
} from './wsl-move-dispositions'

/** UI fields that name a repo, worktree, pane or path. Everything else in the UI state is global. */
export const UI_STATE_DISPOSITIONS = {
  lastActiveRepoId: notApplicableDisposition(38, 'repoId is kept.'),
  pendingRuntimeRepoRemovals: notApplicableDisposition(
    38,
    'Owed to a paired server; a WSL move only moves local projects.'
  ),
  lastActiveWorktreeId: moveDisposition(38, { rewriteDesktopCopy: true }),
  manualRepoOrder: moveDisposition(38, {
    rewriteDesktopCopy: true,
    note: "The desktop copy's hostId changes from 'local' to the WSL host."
  }),
  explorerDisplayRootByWorktree: moveDisposition(39, {
    rewriteDesktopCopy: true,
    newManifestSection: true
  }),
  gitGraphFiltersByWorktree: moveDisposition(38, { rewriteDesktopCopy: true }),
  showDotfilesByWorktree: moveDisposition(38, { rewriteDesktopCopy: true }),
  notificationsMutedByWorktree: moveDisposition(38, { rewriteDesktopCopy: true }),
  threadNotificationSnoozes: notApplicableDisposition(
    38,
    'Temporary delivery policy on the originating host.'
  ),
  filterRepoIds: moveDisposition(38),
  agentsFilterRepoIds: moveDisposition(38),
  setupScriptPromptDismissedRepoIds: moveDisposition(38),
  acknowledgedAgentsByPaneKey: moveDisposition(38, { note: 'Pane keys are kept.' }),
  activityClearedAtByPaneKey: moveDisposition(38, { note: 'Pane keys are kept.' }),
  manuallyUnreadTurnsByPaneKey: moveDisposition(38, { note: 'Pane keys are kept.' }),
  teammateActivityMarks: moveDisposition(38, { note: 'Pane keys are kept.' }),
  trustedOrcaHooks: notApplicableDisposition(
    40,
    'Kept by repoId, which the move keeps; wsl-moved-repo-ui-retention.ts stops the trust prune dropping it.'
  ),
  collapsedGroups: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: 'Repo and project keys are kept; a collapsed host section maps to the WSL host.'
  },
  workspaceCleanup: moveDisposition(38, {
    rewriteDesktopCopy: true,
    note: 'Dismissals are keyed by worktree id.'
  }),
  workspaceHostScope: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: "A 'local' focus also covers the WSL host."
  },
  workspaceHostOrder: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: 'Gains the WSL host when it first owns a project.'
  },
  visibleWorkspaceHostIds: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: "Must not hide the WSL host when 'local' was visible."
  },
  agentsVisibleHostIds: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: "Must not hide the WSL host when 'local' was visible."
  },
  automationHostFilter: {
    disposition: 'rewrite-desktop',
    item: 38,
    note: 'Single-select: a filter on this desktop widens to All hosts once, if the move carried automations.'
  },
  activityInboxHiddenSources: moveDisposition(38, {
    rewriteDesktopCopy: true,
    note: "A moved project, folder or workspace's hidden key moves to the WSL host; a group gains one; sessions keep theirs."
  }),
  jiraQuickFilterState: notApplicableDisposition(38, 'Filters belong to the Jira host.'),
  jiraSavedFilterState: notApplicableDisposition(
    38,
    'Filters belong to the Jira host, not a moved workspace.'
  ),
  taskResumeState: notApplicableDisposition(38),
  hiddenWslMovedProjectKeys: notApplicableDisposition(
    38,
    'Names already-moved projects by the ids a move keeps; pruned once a project is no longer moved.'
  )
} as const satisfies Partial<Record<keyof PersistedUIState, WslMoveFieldDisposition>>

export const UI_STATE_GLOBAL_FIELDS = [
  'activeView',
  'sidebarWidth',
  'sidebarOpen',
  'rightSidebarOpen',
  'rightSidebarTab',
  'rightSidebarExplorerView',
  'rightSidebarWidth',
  'activityBarPosition',
  'activityBarOrder',
  'activityBarBotOrder',
  'activityBarHidden',
  'markdownTocPanelWidth',
  'combinedDiffFileTreeWidth',
  'groupBy',
  'sortBy',
  'projectOrderBy',
  'showActiveOnly',
  'hideSleepingWorkspaces',
  'showSleepingWorkspaces',
  'showInactiveWorkspaces',
  'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces',
  'hideCliCreatedWorkspaces',
  'hideDetachedHeadWorkspaces',
  'hideWorkspacesFromOtherDevices',
  'hidePoppedOutWorkspaces',
  'alwaysShowDefaultBranchWorkspace',
  'agentsHideWorkspacesFromOtherDevices',
  'agentsHideAutomationGeneratedWorkspaces',
  'agentsHideCliCreatedWorkspaces',
  'hideBotCreatedWorkspaces',
  'botSidebarView',
  'botSidebarFolders',
  'botsVisibleHostIds',
  'botChatFolds',
  'botGroupItemsEverywhere',
  'botItemActivityMarks',
  'activityMarkSeeds',
  'agentsShowChildAgents',
  'agentsCompactMode',
  'agentsShowSearch',
  'agentsReadFilter',
  'agentsGroupBy',
  'agentsCollapsedGroups',
  'activityInboxStatusFilter',
  'activityInboxSourceLevel',
  'activityInboxGroupBy',
  'activityInboxView',
  'uiZoomLevel',
  'editorFontZoomLevel',
  'nativeChatFontSize',
  'worktreeCardProperties',
  '_worktreeCardModeDefaulted',
  'showAgentModels',
  'agentActivityDisplayMode',
  'workspaceStatuses',
  'workspaceBoardOpacity',
  'workspaceBoardColumnWidth',
  'sidebarBotsHeight',
  'sidebarThreadsHeight',
  'sidebarThreadsSizedWithoutProjects',
  'sidebarProjectsFirst',
  'sidebarThreadsPosition',
  'syncTaskStatusFromWorkspaceBoard',
  'statusBarItems',
  'statusBarVisible',
  'usagePercentageDisplay',
  'statusBarUsageMode',
  'usageMachine',
  'statusBarUsageFormat',
  'dismissedUpdateVersion',
  'dismissedUnexpectedSignoutVersion',
  'lastUpdateCheckAt',
  'releaseChannelOverride',
  'pendingUpdateNudgeId',
  'dismissedUpdateNudgeId',
  'notificationPermissionRequested',
  'onboardingSettled',
  'launchesSinceOnboardingClosed',
  'onboardingLastLaunchId',
  'updateReassuranceSeen',
  'seenMacosUpdateRequirement',
  'setupGuideSidebarDismissed',
  'setupGuideBrowserMilestoneMigrated',
  'setupGuideBrowserMilestoneLegacyComplete',
  'browserImportHintHidden',
  'trayMinimizeNoticeShown',
  'mobileEmulatorTabIntroDismissed',
  'mobileEmulatorAgentSetupDismissed',
  'projectOrderManualDefaultNoticeDismissed',
  'usagePercentageDisplayChangeNoticeDismissed',
  'statusBarCompactChangeNoticeDismissed',
  'usageEmptyStateDismissed',
  'pluginsAlphaNoticeDismissed',
  'codexTerminalServerIsolationNoticeSeen',
  'botFollowUpsChangeNoticeSeen',
  'codexSharedSettingsNoticeSeen',
  'localBaseRefSuggestionFirstSkipped',
  'worktreeCardsUpdateNoticeSeen',
  'worktreeCardsIntroNoticeSeen',
  'worktreeCardsV2IntroNoticeSeen',
  'worktreeCardsMinimalDisplayIntroSeen',
  'appRailIntroSeen',
  'speechModelUpdateNoticeSeen',
  'claudeDiffPanelNoticeSeen',
  'claudeAccountSignInNoticeSeen',
  'wslMovedSectionCollapsed',
  'browserDefaultUrl',
  'browserDefaultSearchEngine',
  'browserDefaultZoomLevel',
  'browserKagiSessionLink',
  'browserDevToolsDock',
  'browserExtensionSidePanelWidth',
  'windowBounds',
  'windowMaximized',
  'windowFullScreen',
  'dashboardPopoutBounds',
  'starNagBaselineAgents',
  'starNagAppVersion',
  'starNagNextThreshold',
  'starNagCompleted',
  'starNagDeferredUntil',
  'starNagAgentValueMomentAppVersion',
  'starNagCleanAgentRuns',
  'petVisible',
  'petId',
  'customPets',
  'petSize',
  'petOutsideWindow',
  'petWindowAnchor',
  'sidekickVisible',
  'sidekickId',
  'customSidekicks',
  'sidekickSize',
  'featureTipsSeenIds',
  'featureInteractions',
  'contextualToursSeenIds',
  'contextualToursAutoEligible',
  'osc52ClipboardDefaultOnNoticePending',
  '_agentsReadFilterDefaultedToUnread',
  '_antigravityStatusBarDefaultAdded',
  '_antigravityStatusBarDefaultRestored',
  '_cursorStatusBarDefaultAdded',
  '_copilotStatusBarDefaultAdded',
  '_deepseekStatusBarDefaultAdded',
  '_expandedWorktreeCardPropertiesDefaulted',
  '_explorerDisplayRootMigrated',
  '_gitBlameStatusBarDefaultAdded',
  '_grokStatusBarDefaultAdded',
  '_hostWorktreeCardPropertyDefaulted',
  '_inlineAgentsDefaultedForAllUsers',
  '_inlineAgentsDefaultedForExperiment',
  '_jiraIssueWorktreeCardPropertyDefaulted',
  '_kimiStatusBarDefaultAdded',
  '_minimaxStatusBarDefaultAdded',
  '_mistralVibeStatusBarDefaultAdded',
  '_museStatusBarDefaultAdded',
  '_portsStatusBarDefaultAdded',
  '_sortBySmartMigrated',
  '_workspaceStatusesDefaultOrderMigrated',
  '_workspaceStatusesDefaultVisualsMigrated',
  '_workspaceStatusesDefaultWorkflowMigrated',
  '_workspaceStatusesReorderedDefaultRepaired',
  '_zcodeStatusBarDefaultAdded'
] as const satisfies readonly (keyof PersistedUIState)[]

// Exhaustiveness prevents moves stranding newly added workspace state.
type UnclassifiedUiField = Exclude<
  keyof PersistedUIState,
  keyof typeof UI_STATE_DISPOSITIONS | (typeof UI_STATE_GLOBAL_FIELDS)[number]
>
const uiStateExhaustive: [UnclassifiedUiField] extends [never] ? true : never = true
void uiStateExhaustive

/** Settings are desktop-global. These are the ones holding a path, each decided (item 41). */
export const SETTINGS_KEYS_NAMING_A_PATH = {
  workspaceDir: 'Desktop default for new workspaces; the host has its own.',
  floatingTerminalCwd: 'The floating terminal stays a desktop terminal; D4 rewrites a UNC cwd.',
  floatingTerminalTrustedCwds: 'Same as floatingTerminalCwd.',
  devPluginPaths: 'Desktop plugin paths.',
  agentStateRulesPath: 'Desktop file.',
  androidSdkPath: 'Desktop SDK.',
  codexSessionSourceHome:
    "Per-distro Codex history home; the host's own history scan needs it (Track E), the mover does not."
} as const satisfies Partial<Record<keyof GlobalSettings, string>>
