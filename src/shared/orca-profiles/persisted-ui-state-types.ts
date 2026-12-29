import type { ActivitySourceLevel } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { GitHistoryRefs } from '../git/history/git-history-types'
import type { BotChatFold } from '../bots/chat-tree/bot-chat-tree'
import type { BotItemActivityMark } from '../bots/items/bot-item-activity-marks'
import type { JiraQuickFilterState } from '../jira/jira-quick-filters'
import type { BrowserDevToolsDockLayout } from '../browser/devtools/browser-devtools-dock'
import type { ThreadNotificationSnooze } from '../notifications/thread-snooze'
import type { JiraSavedFilterState } from '../jira/jira-saved-filters'
import type { ReleaseChannel } from '../updater/release-channel'
import type { WorkspaceCleanupUIState } from '../workspace-cleanup/workspace-cleanup'
import type { FeatureTipSeenId } from '../feature-education/feature-tips'
import type { ContextualTourId } from '../feature-education/contextual-tours/contextual-tours'
import type { FeatureInteractionState } from '../feature-education/interactions/feature-interactions'
import type { UsagePercentageDisplay } from '../agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../status-bar/status-bar-usage-mode'
import type { UsageMachine } from '../agent-usage/display/usage-machine'
import type { StatusBarUsageFormat } from '../status-bar/status-bar-usage-format'
import type { PersistedTrustedOrcaHooks } from '../workspace-setup/orca-yaml-hook-types'
import type { CustomPet } from '../pets/pet-types'
import type {
  AgentActivityDisplayMode,
  ManualRepoOrderEntry,
  ProjectOrderBy,
  ActivityBarPosition,
  RightSidebarExplorerView,
  RightSidebarTab,
  StatusBarItem,
  TaskResumeState,
  TopLevelView,
  VisibleWorkspaceHostIds,
  WorkspaceHostOrder,
  WorkspaceHostScope,
  WorktreeCardProperty
} from '../ui-chrome/ui-chrome-types'
import type {
  ActivityGroupBy,
  ActivityInboxGroupBy,
  ActivityInboxStatusFilter,
  ThreadReadFilter
} from '../agent-status/presentation/agents-view-thread-filters'
import type { WorkspaceStatusDefinition } from '../worktree/types'
import type { PersistedAutomationHostFilter } from '../automations/ownership/automation-host-filter'
import type { PendingRuntimeRepoRemoval } from '../remote-runtime/host-catalog/pending-runtime-repo-removal'
import type { BotFolderMirror } from '../bots/folders/bot-folder-mirror'
import type { BotSidebarView } from '../bots/sidebar/bot-sidebar-view'

export type PersistedUIState = {
  gitGraphFiltersByWorktree?: Record<string, GitHistoryRefs>
  /** Paired-server project removals still owed to their server; optional so older builds ignore it. */
  pendingRuntimeRepoRemovals?: PendingRuntimeRepoRemoval[]
  jiraSavedFilterState?: JiraSavedFilterState
  jiraQuickFilterState?: JiraQuickFilterState
  lastActiveRepoId: string | null
  lastActiveWorktreeId: string | null
  /** Active top-level view at save time, restored on relaunch; sanitized to 'terminal' if unknown or now-gated. */
  activeView: TopLevelView
  sidebarWidth: number
  sidebarOpen?: boolean
  rightSidebarOpen: boolean
  rightSidebarTab: RightSidebarTab
  rightSidebarExplorerView: RightSidebarExplorerView
  rightSidebarWidth: number
  /** Right sidebar activity-bar edge. Missing on older profiles, which stay at the top. */
  activityBarPosition?: ActivityBarPosition
  activityBarOrder?: string[]
  activityBarBotOrder?: string[]
  activityBarHidden?: string[]
  markdownTocPanelWidth?: number
  combinedDiffFileTreeWidth?: number
  groupBy: 'none' | 'workspace-status' | 'repo' | 'pr-status'
  sortBy: 'name' | 'smart' | 'recent' | 'repo' | 'manual'
  /** Project-header order in repo grouping, independent of workspace sort: manual permits drag, recent follows visible activity. */
  projectOrderBy: ProjectOrderBy
  /** Deprecated; the Active only filter is retired and ignored on hydration. */
  showActiveOnly: boolean
  /** Hide sleeping/inactive workspaces from workspace navigation. Off by default. */
  hideSleepingWorkspaces?: boolean
  /** Which execution hosts the sidebar shows; `all` = mixed view, specific IDs focus without tearing down other hosts' sessions. */
  workspaceHostScope?: WorkspaceHostScope
  /** Which execution hosts the sidebar shows; `null` = sticky all-hosts so new hosts appear automatically. */
  visibleWorkspaceHostIds?: VisibleWorkspaceHostIds
  /** User-defined sidebar order for host sections; missing/new hosts append in discovered order. */
  workspaceHostOrder?: WorkspaceHostOrder
  /** Automations page host filter. Stores only a canonical host key; invalid values degrade to all hosts. */
  automationHostFilter?: PersistedAutomationHostFilter
  /** Desktop-owned all-host repo order; host-qualified identities keep a manual cross-host interleaving while each host owns its local permutation. */
  manualRepoOrder?: ManualRepoOrderEntry[]
  /** Deprecated legacy positive-form setting. Ignored on hydration. */
  showSleepingWorkspaces?: boolean
  /** Deprecated legacy name used by a short-lived build. Ignored on hydration. */
  showInactiveWorkspaces?: boolean
  /** Hide the repo's checked-out branch from workspace nav (sidebar, Cmd+J); folder-mode repos are unaffected (empty-branch worktrees excluded). */
  hideDefaultBranchWorkspace: boolean
  /** Hide workspaces created by automation new-per-run dispatches. */
  hideAutomationGeneratedWorkspaces?: boolean
  /** Hide workspaces created through `orca worktree create`. */
  hideCliCreatedWorkspaces?: boolean
  /** Hide workspaces sitting on a detached HEAD; folder workspaces (no head at all) are unaffected. */
  hideDetachedHeadWorkspaces?: boolean
  /** Hide workspaces with known provenance from another paired device or the host UI. */
  hideWorkspacesFromOtherDevices?: boolean
  /** Hide workspaces, folder workspaces, and projects owned by another desktop window. */
  hidePoppedOutWorkspaces?: boolean
  /** Keep each project's main workspace out of the "Hide sleeping" sweep. Absent means on (#8873). */
  alwaysShowDefaultBranchWorkspace?: boolean
  /** Per-worktree Explorer dotfile visibility. Missing entries inherit the default: show. */
  _explorerDisplayRootMigrated?: boolean
  explorerDisplayRootByWorktree?: Record<string, string>
  showDotfilesByWorktree?: Record<string, boolean>
  /** Per-worktree notification mute. Missing entries inherit the default: not muted. */
  notificationsMutedByWorktree?: Record<string, boolean>
  /** Expired entries keep only the last revision, so an offline client cannot restart a mute. */
  threadNotificationSnoozes?: Record<string, ThreadNotificationSnooze | number>
  filterRepoIds: string[]
  /** Agents host scope stays separate from navigation filters; null means all hosts. */
  agentsVisibleHostIds?: VisibleWorkspaceHostIds
  /** Agents-view project filter; empty = all projects. Separate from filterRepoIds (workspace nav). */
  agentsFilterRepoIds?: string[]
  /** Agents-view workspace-origin filters; separate from the workspace-nav hide flags. Absent means off. */
  agentsHideWorkspacesFromOtherDevices?: boolean
  agentsHideAutomationGeneratedWorkspaces?: boolean
  agentsHideCliCreatedWorkspaces?: boolean
  /** A bot's workspaces list only under the bot, not in their project. Absent means on. */
  hideBotCreatedWorkspaces?: boolean
  /** The Bots section's Bot options. Absent means Manual order, nothing hidden. */
  botSidebarView?: BotSidebarView
  botSidebarFolders?: BotFolderMirror
  /** The Bots section's host filter; null means all hosts. Separate from the projects' and Agents'. */
  botsVisibleHostIds?: VisibleWorkspaceHostIds
  /** A bot chat's manual fold in Activity and the sidebar, by `botChatFoldKey`. Absent means none. */
  botChatFolds?: Record<string, BotChatFold>
  /** Groups whose Items tab shows Everywhere, by `botHostKey`. Absent means every group shows its own work. */
  botGroupItemsEverywhere?: string[]
  /** Activity's per-item read/clear/unread marks on bots' Needs you items, keyed host\0bot\0uid; this device's own. */
  botItemActivityMarks?: Record<string, BotItemActivityMark>
  /**
   * What this device has once sent its own Activity marks to (`activityMarkSeedKey`), so afterwards the host's
   * absence of a mark means deleted, not never had. This device's own.
   */
  activityMarkSeeds?: string[]
  /** Agents-view: include child (orchestration-dispatched) agent threads. Absent means off. */
  agentsShowChildAgents?: boolean
  /** Agents-view compact thread rows. Absent means on. */
  agentsCompactMode?: boolean
  /** Agents sidebar search field visibility. Absent means on. */
  agentsShowSearch?: boolean
  /** Agents-view unread-only thread filter. Absent means 'unread'. */
  agentsReadFilter?: ThreadReadFilter
  /** Agents-view thread grouping. Absent means 'status'. */
  agentsGroupBy?: ActivityGroupBy
  /** Agents-view folded thread groups, by group key; kept while a group is empty. Absent means none. */
  agentsCollapsedGroups?: string[]
  /** Activity inbox status filter (rail on). Absent means 'all'. */
  activityInboxStatusFilter?: ActivityInboxStatusFilter
  /** Projects and sessions Activity leaves out, as source keys. */
  activityInboxHiddenSources?: string[]
  /** How finely Activity lists sources in its Show menu and chips. */
  activityInboxSourceLevel?: ActivitySourceLevel
  /** Group by in the Activity inbox; absent means a flat list. */
  activityInboxGroupBy?: ActivityInboxGroupBy
  collapsedGroups: string[]
  uiZoomLevel: number
  editorFontZoomLevel: number
  /** Per-window native chat text size for secondary windows (px, 12–28); main uses settings.nativeChatAppearance.fontSize. */
  nativeChatFontSize?: number
  worktreeCardProperties: WorktreeCardProperty[]
  /** One-shot migration flag for deriving card properties from the two worktree card modes. */
  _worktreeCardModeDefaulted?: boolean
  showAgentModels?: boolean
  agentActivityDisplayMode?: AgentActivityDisplayMode
  workspaceStatuses?: WorkspaceStatusDefinition[]
  workspaceBoardOpacity?: number
  workspaceBoardColumnWidth?: number
  /** Dragged cap on the sidebar Bots section in px; absent or null keeps the default 40% cap. */
  sidebarBotsHeight?: number | null
  sidebarThreadsHeight?: number | null
  /** The Threads height was dragged with the Projects list out of view, so it must leave that list room. */
  sidebarThreadsSizedWithoutProjects?: boolean
  sidebarProjectsFirst?: boolean
  /** How many sidebar sections sit above Threads; absent keeps it last. */
  sidebarThreadsPosition?: number
  syncTaskStatusFromWorkspaceBoard?: boolean
  /** Migrate reversed defaults once; never infer later user order from IDs/labels. */
  _workspaceStatusesDefaultOrderMigrated?: boolean
  /** One-shot repair flag for the exact default payload a short-lived build persisted in reverse workflow order. */
  _workspaceStatusesReorderedDefaultRepaired?: boolean
  /** One-shot migration flag for default status workflow labels/visuals; only exact legacy defaults migrate, customized statuses preserved. */
  _workspaceStatusesDefaultWorkflowMigrated?: boolean
  /** One-shot migration flag for the old default status visuals; once stamped, user-authored colors/icons are preserved. */
  _workspaceStatusesDefaultVisualsMigrated?: boolean
  /** One-shot migration flag for adding the default-on Ports status item. */
  _portsStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on Kimi status item. */
  _kimiStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on MiniMax status item. */
  _minimaxStatusBarDefaultAdded?: boolean
  /** Legacy flag from before PR #50137 removed the item; kept for older builds sharing the profile. */
  _antigravityStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for restoring the default-on Antigravity status item after PR #50137 removed it. */
  _antigravityStatusBarDefaultRestored?: boolean
  /** One-shot migration flag for adding the default-on Grok status item. */
  _grokStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on Cursor status item. */
  _cursorStatusBarDefaultAdded?: boolean
  _copilotStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on ZCode status item. */
  _zcodeStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on Muse status item. */
  _museStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on DeepSeek status item. */
  _deepseekStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on Mistral Vibe status item. */
  _mistralVibeStatusBarDefaultAdded?: boolean
  /** One-shot migration flag for adding the default-on Git blame status item. */
  _gitBlameStatusBarDefaultAdded?: boolean
  statusBarItems: StatusBarItem[]
  statusBarVisible: boolean
  /** Why: this is client-side presentation, not a provider/account or execution-host setting. */
  usagePercentageDisplay?: UsagePercentageDisplay
  /** Client-side footer presentation; verbose preserves the pre-roster all-window default. */
  statusBarUsageMode?: StatusBarUsageMode
  /** Machine the usage popover shows; null or absent follows the focused workspace. */
  usageMachine?: UsageMachine
  /** User template for footer usage text; empty template keeps the built-in rendering. */
  statusBarUsageFormat?: StatusBarUsageFormat
  dismissedUpdateVersion: string | null
  /** Sign-out event id (or legacy app version) for which the sign-out notice was seen or dismissed. */
  dismissedUnexpectedSignoutVersion?: string | null
  lastUpdateCheckAt: number | null
  /** Dev-only update channel override; absent means the build's own channel. */
  releaseChannelOverride?: ReleaseChannel | null
  pendingUpdateNudgeId?: string | null
  dismissedUpdateNudgeId?: string | null
  /** False until onboarding closed 2+ launches and 24h ago; absent means a profile saved before this rule, so settled. */
  onboardingSettled?: boolean
  /** Launches started since onboarding closed, counted only while onboardingSettled is false. */
  launchesSinceOnboardingClosed?: number
  onboardingLastLaunchId?: string
  /** Whether Orca already tried triggering the macOS notification permission dialog; prevents re-firing every launch. */
  notificationPermissionRequested?: boolean
  /** Once the "your sessions won't be interrupted" reassurance card is seen, never show it again. */
  updateReassuranceSeen?: boolean
  /** macOS major whose update-requirement notice was seen; a later requirement shows it again. */
  seenMacosUpdateRequirement?: string | null
  /** Renderer ui:set acknowledgments by pane/turn timestamp; persist so seen rows stay read after restart. */
  acknowledgedAgentsByPaneKey?: Record<string, number>
  /** Renderer ui:set cutoffs hide events at/before the timestamp; persist so cleared rows stay hidden after restart. */
  activityClearedAtByPaneKey?: Record<string, number>
  /** Renderer ui:set explicit unread turn stamps survive restart alongside acknowledgments and cutoffs. */
  manuallyUnreadTurnsByPaneKey?: Record<string, number>
  /** Each workspace teammate's own three Activity marks above, by Orca account; the owner's stay above. */
  teammateActivityMarks?: Record<
    string,
    {
      acknowledgedAgentsByPaneKey?: Record<string, number>
      activityClearedAtByPaneKey?: Record<string, number>
      manuallyUnreadTurnsByPaneKey?: Record<string, number>
    }
  >
  /** Legacy sidebar dismissal used to migrate browser milestone progress. */
  setupGuideSidebarDismissed?: boolean
  /** One-shot marker for the browser setup-guide milestone; profiles missing it are evaluated once in the renderer (completion needs runtime probes). */
  setupGuideBrowserMilestoneMigrated?: boolean
  /** Existing users who completed/dismissed the pre-browser checklist stay complete after the browser milestone is added. */
  setupGuideBrowserMilestoneLegacyComplete?: boolean
  /** User-dismissed browser import toolbar hint; import stays available from Settings > Browser and the overflow menu. */
  browserImportHintHidden?: boolean
  /** Why: Windows-only. Set once on first hide to tray so the "Orca is still running" notice shows only once. */
  trayMinimizeNoticeShown?: boolean
  /** Set by the OSC 52 default-on migration when it overrode a persisted `false`; the renderer shows one notice and clears it. */
  osc52ClipboardDefaultOnNoticePending?: boolean
  /** User dismissed the first-run Mobile Emulator intro; reversible only by re-enabling the feature in Settings. */
  mobileEmulatorTabIntroDismissed?: boolean
  /** User deferred the in-pane Mobile Emulator CLI + skill setup guide. */
  mobileEmulatorAgentSetupDismissed?: boolean
  /** One-shot rollout notice for manual project ordering default; absent or true keeps the sidebar callout hidden. */
  projectOrderManualDefaultNoticeDismissed?: boolean
  /** One-shot notice that usage meters show percent used, not remaining; absent resolves on load (new profiles dismissed, upgraded see it once). */
  usagePercentageDisplayChangeNoticeDismissed?: boolean
  /** One-time Compact notice; load decides eligibility before filling missing preferences. */
  statusBarCompactChangeNoticeDismissed?: boolean
  /** Retired Alpha banner dismissal; kept because a paired client from an older build may still send it. */
  pluginsAlphaNoticeDismissed?: boolean
  /** User-hidden empty-state usage CTA; permanently hides the "Connect AI accounts" prompt even if providers are later disconnected. */
  usageEmptyStateDismissed?: boolean
  /** One-shot toast announcing per-terminal Codex servers; set when shown, so absent means not yet seen. */
  codexTerminalServerIsolationNoticeSeen?: boolean
  /** One-shot toast that bots now steer follow-ups instead of queueing; new profiles start seen, absent means not yet seen. */
  botFollowUpsChangeNoticeSeen?: boolean
  /** Windows one-shot toast for Codex moving onto ~/.codex; set when shown, so absent means not yet seen. */
  codexSharedSettingsNoticeSeen?: boolean
  /** False until the first post-onboarding "keep main up to date" prompt was skipped; absent means a profile saved before that rule. */
  localBaseRefSuggestionFirstSkipped?: boolean
  /** One-shot sidebar note announcing the reworked experimental worktree cards; set on first evaluation, so absent means not yet decided. */
  worktreeCardsUpdateNoticeSeen?: boolean
  /** One-shot sidebar note inviting Classic users to preview the experimental worktree cards; set when shown. */
  worktreeCardsIntroNoticeSeen?: boolean
  /** One-shot sidebar note inviting PR focused (v1) users to preview Minimal (v2) worktree cards; set when shown. */
  worktreeCardsV2IntroNoticeSeen?: boolean
  /** One-shot sidebar note showing new Minimal-only users card display toggles after their first agent run; set when shown. */
  worktreeCardsMinimalDisplayIntroSeen?: boolean
  /** Suppress the App rail intro for new profiles, previous rail users and anyone already shown it. */
  appRailIntroSeen?: boolean
  /** Retired launch card for the speech model update; kept because a paired client from that build still sends it. */
  speechModelUpdateNoticeSeen?: boolean
  /** One-shot pane banner explaining Claude Code's own diff panel; set when the user closes it. */
  claudeDiffPanelNoticeSeen?: boolean
  /** Retired one-shot Claude sign-in toast; kept because a paired client from that build still sends it. */
  claudeAccountSignInNoticeSeen?: boolean
  /** URL for new browser tabs; null = blank tab. */
  browserDefaultUrl?: string | null
  browserDefaultSearchEngine?: 'google' | 'duckduckgo' | 'bing' | 'kagi' | null
  /** Electron browser zoom level applied when a new local browser tab is created. */
  browserDefaultZoomLevel?: number
  /** Optional Kagi private-session link used only when Kagi is the search engine. */
  browserKagiSessionLink?: string | null
  /** Side and size of DevTools docked in a browser pane; one choice for every page, like Chrome. */
  browserDevToolsDock?: BrowserDevToolsDockLayout
  /** Width of extension side panels, in CSS px; one width for every extension, like Chrome. */
  browserExtensionSidePanelWidth?: number
  /** Saved window bounds so the app restores last position/size instead of maximizing each launch. */
  windowBounds?: { x: number; y: number; width: number; height: number } | null
  /** Whether the window was maximized when it was last closed. */
  windowMaximized?: boolean
  /** Whether the window was in native fullscreen when it was last closed. */
  windowFullScreen?: boolean
  /** Dashboard popout bounds, independent of main-window bounds. */
  dashboardPopoutBounds?: { x: number; y: number; width: number; height: number } | null
  /** Migrate legacy recent→smart once so later activity-based recent selections survive. */
  _sortBySmartMigrated?: boolean
  /** One-shot rollout marker switching legacy 'all' profiles to 'unread' once; once stamped, explicit 'all' or 'unread' persists. */
  _agentsReadFilterDefaultedToUnread?: boolean
  /** Rollback field only: every load stamps it, so it cannot gate migration; use _inlineAgentsDefaultedForAllUsers. */
  _inlineAgentsDefaultedForExperiment?: boolean
  /** One-shot flag for the inline-agents default-on rollout; distinct from _inlineAgentsDefaultedForExperiment, which was stamped every load and is permanently dirty. */
  _inlineAgentsDefaultedForAllUsers?: boolean
  /** One-shot migration flag for split-out card properties, set once so later deliberate unchecks of Linear issue/Ports stick across restarts. */
  _expandedWorktreeCardPropertiesDefaulted?: boolean
  /** One-shot backfill flag for 'jira-issue', which joined the defaults after the expansion migration had already stamped upgraded profiles. */
  _jiraIssueWorktreeCardPropertyDefaulted?: boolean
  /** One-shot backfill flag for 'host', which became a toggleable property after earlier profiles were already stamped. */
  _hostWorktreeCardPropertyDefaulted?: boolean
  /** Agent total when the star countdown began or was deferred; preserved across app updates. */
  starNagBaselineAgents?: number | null
  /** Legacy baseline version retained for older builds; no longer resets the countdown. */
  starNagAppVersion?: string | null
  /** Next agents-since-baseline threshold that fires the star-nag; starts at 35, doubles per dismissal without starring. */
  starNagNextThreshold?: number
  /** Once the user has starred Orca (any entry point), permanently suppress the nag. */
  starNagCompleted?: boolean
  /** Timestamp until which nonterminal dismissals suppress threshold prompts (force-show bypasses for dev/testing). */
  starNagDeferredUntil?: number | null
  /** Version that consumed the one-time value-moment ask; any saved version suppresses future attempts. Main-owned. */
  starNagAgentValueMomentAppVersion?: string | null
  /** Clean agent completions counted toward the value-moment star ask; capped once it qualifies. */
  starNagCleanAgentRuns?: number
  trustedOrcaHooks?: PersistedTrustedOrcaHooks
  setupScriptPromptDismissedRepoIds?: string[]
  /** Collapses the sidebar's "Moved to WSL host" list to its header. Desktop-only. */
  wslMovedSectionCollapsed?: boolean
  /** Moved-project entries the user hid from that list (`wslMovedProjectKey`); dropped once the project is no longer moved. */
  hiddenWslMovedProjectKeys?: string[]
  /** Pet overlay visibility, separate from the experimentalPet settings flag so "Hide pet" is a reversible dismiss; absent = true. */
  petVisible?: boolean
  /** Active pet id (bundled id or custom UUID); unknown ids fall back to the default on read so a removed custom pet doesn't blank the overlay. */
  petId?: string
  /** Metadata index for user-uploaded pet images; bytes live under legacy userData/sidekicks/custom/. */
  customPets?: CustomPet[]
  /** Pet overlay size in CSS pixels (square); clamped to [PET_SIZE_MIN, PET_SIZE_MAX] on read. */
  petSize?: number
  /** Shows the pet in its own always-on-top window instead of inside Orca. */
  petOutsideWindow?: boolean
  /** Where that window's pet stands (bottom center, screen DIPs). Desktop-only. */
  petWindowAnchor?: { x: number; y: number } | null
  /** Legacy keys from before the sidekick -> pet rename; read only during migration, new writes use pet* above. */
  sidekickVisible?: boolean
  sidekickId?: string
  customSidekicks?: CustomPet[]
  sidekickSize?: number
  /** Page-position state for Tasks: only transient tabs/searches (source/repo/team/project selections use their own settings paths). */
  taskResumeState?: TaskResumeState
  workspaceCleanup?: WorkspaceCleanupUIState
  /** Feature tips already surfaced; startup opens the tips modal only when a current tip id is missing here. */
  featureTipsSeenIds?: FeatureTipSeenId[]
  /** Feature ids the user has actually used; education surfaces skip teaching already-discovered features. */
  featureInteractions?: FeatureInteractionState
  /** Contextual tours already surfaced; unknown ids ignored on hydration for downgrade/upgrade forward-compat. */
  contextualToursSeenIds?: ContextualTourId[]
  /** Whether this profile may receive automatic contextual tours; missing = renderer hasn't classified the profile yet. */
  contextualToursAutoEligible?: boolean
}

export type OnboardingProgress = Readonly<
  Pick<
    PersistedUIState,
    | 'onboardingSettled'
    | 'launchesSinceOnboardingClosed'
    | 'onboardingLastLaunchId'
    | 'starNagCleanAgentRuns'
    | 'starNagCompleted'
    | 'starNagAgentValueMomentAppVersion'
    | 'starNagDeferredUntil'
  >
>
