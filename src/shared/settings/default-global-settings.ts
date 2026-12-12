/* eslint-disable max-lines -- Why: one flat defaults literal; splitting it would scatter the GlobalSettings shape across files. */
import type { GlobalSettings } from './global-settings-types'
import { DEFAULT_EXPERIMENTAL_SETTINGS } from './default-experimental-settings'
import type { NotificationSettings } from '../notifications/notification-settings-types'
import type { VoiceSettings } from '../speech/speech-types'
import { DEFAULT_TERMINAL_FONT_WEIGHT_BOLD } from '../terminal/appearance/terminal-fonts'
import { DEFAULT_TERMINAL_SCROLLBAR_WIDTH } from '../terminal/appearance/terminal-scroll-settings'
import { getDefaultTerminalQuickCommands } from '../terminal/quick-commands/terminal-quick-commands'
import { TASK_PROVIDERS } from '../work-items/task-providers'
import {
  getDefaultCommitMessageAiSettings,
  getDefaultSourceControlAiSettings
} from '../source-control/ai/settings/source-control-ai-settings'
import { DEFAULT_APP_ICON_ID } from '../app-lifecycle/identity/app-icon'
import { DEFAULT_OPEN_IN_APPLICATIONS } from '../editor/launch/open-in-applications'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import { DEFAULT_BROWSER_MEMORY_SAVER_HOURS } from '../browser/guest-lifecycle/browser-memory-saver'
import { DEFAULT_DISABLED_TUI_AGENTS } from '../agent-launch/catalog/tui-agent-selection'
import { UI_LANGUAGE_SYSTEM } from '../i18n/ui-language'
import {
  DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  DEFAULT_LEFT_SIDEBAR_TINT_OPACITY
} from '../sidebar-list/appearance/left-sidebar-appearance'
import { DEFAULT_SOURCE_CONTROL_GROUP_ORDER } from '../source-control/listing/source-control-group-order'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../terminal/replay/terminal-scrollback-policy'
import { NESTED_WORKER_MAX_DEPTH_DEFAULT } from '../orchestration/workers/nested-worker-depth'
import { getDefaultWorkspaceCleanupRules } from '../workspace-cleanup/workspace-cleanup-policy'

export function buildDefaultSettings(args: {
  workspaceDir: string
  appFontFamily: string
  editorAutoSaveDelayMs: number
  primarySelectionMiddleClickPaste: boolean
  primarySelectionDefaultedForLinux: boolean
  terminalFontFamily: string
  terminalFontWeight: number
  terminalFontWeightWindowsRegular?: GlobalSettings['terminalFontWeightWindowsRegular']
  terminalInactivePaneOpacity: number
  terminalRightClickToPaste: boolean
  notifications: NotificationSettings
  voice: VoiceSettings
}): GlobalSettings {
  return {
    workspaceDir: args.workspaceDir,
    worktreeVisibilityDefaults: { external: 'hide' },
    workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules(),
    nestWorkspaces: true,
    workspaceDirHistory: [],
    refreshLocalBaseRefOnWorktreeCreate: false,
    localBaseRefSuggestionDismissed: false,
    autoRenameBranchFromWork: true,
    autoRenameBranchFromWorkDefaultedOn: true,
    branchPrefix: 'git-username',
    branchPrefixCustom: '',
    jiraIssueKeyCasing: 'lowercase',
    theme: 'system',
    pluginAppTheme: null,
    pluginAppThemeLight: null,
    pluginAppThemeDark: null,
    editorThemeLight: null,
    editorThemeDark: null,
    pluginIconTheme: null,
    leftSidebarAppearanceMode: 'default',
    leftSidebarTintColor: DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
    leftSidebarTintOpacity: DEFAULT_LEFT_SIDEBAR_TINT_OPACITY,
    uiLanguage: UI_LANGUAGE_SYSTEM,
    uiLanguagePortugueseMigrationApplied: true,
    appIcon: DEFAULT_APP_ICON_ID,
    appFontFamily: args.appFontFamily,
    editorAutoSave: false,
    editorFormatOnSave: false,
    editorInsertFinalNewline: false,
    editorEndOfLine: 'auto',
    editorAutoSaveDelayMs: args.editorAutoSaveDelayMs,
    editorMinimapEnabled: false,
    editorInlineBlame: false,
    // Why empty: the editor keeps following the terminal font unless the user opts in.
    editorFontFamily: '',
    editorWordWrap: true,
    editorRemoteJsonSchemas: true,
    richMarkdownSpellcheckEnabled: true,
    markdownDefaultViewMode: 'rich',
    markdownReviewToolsEnabled: true,
    primarySelectionMiddleClickPaste: args.primarySelectionMiddleClickPaste,
    primarySelectionMiddleClickPasteDefaultedForLinux: args.primarySelectionDefaultedForLinux,
    primarySelectionMiddleClickPasteDefaultedForTerminalDefaults:
      args.primarySelectionMiddleClickPaste,
    terminalFontSize: 14,
    terminalFontFamily: args.terminalFontFamily,
    terminalFontWeight: args.terminalFontWeight,
    terminalFontWeightWindowsRegular: args.terminalFontWeightWindowsRegular,
    terminalFontWeightBold: DEFAULT_TERMINAL_FONT_WEIGHT_BOLD,
    terminalLineHeight: 1,
    terminalScrollSensitivity: 1.15,
    terminalFastScrollSensitivity: 5,
    terminalTuiScrollSensitivity: 1,
    terminalTuiScrollSensitivityDefaultedToOne: true,
    // Why: "auto" uses WebGL when supported, falling back to DOM on renderer failure or software/unknown GPU.
    terminalGpuAcceleration: 'auto',
    // Why 'auto': enable ligatures only for known ligature fonts, never forced. Resolver in shared/terminal-ligatures.ts.
    terminalLigatures: 'auto',
    // Lazy image addon stays off the critical path and creates canvas layers only on first image; decoder setup still has overhead.
    terminalInlineImages: true,
    terminalDroppedImagesPreview: true,
    terminalCursorStyle: 'block',
    terminalCursorStyleDefaultedToBlock: true,
    terminalCursorBlink: true,
    terminalThemeDark: 'Ghostty Default Style Dark',
    terminalDividerColorDark: '#3f3f46',
    terminalUseSeparateLightTheme: true,
    terminalColorOverridesSplit: true,
    terminalThemeLight: 'Builtin Tango Light',
    claudeCodeThemeSync: false,
    terminalCustomThemes: [],
    terminalDividerColorLight: '#d4d4d8',
    terminalInactivePaneOpacity: args.terminalInactivePaneOpacity,
    terminalActivePaneOpacity: 1,
    terminalPaneOpacityTransitionMs: 140,
    terminalDividerThicknessPx: 3,
    // Why: Windows paste-on-right-click matches native convention; macOS/Linux keep right-click for the context menu.
    terminalRightClickToPaste: args.terminalRightClickToPaste,
    terminalRightClickToPasteDefaultedForPlatform: true,
    terminalWindowsShell: 'powershell.exe',
    terminalDefaultShell: '',
    terminalWindowsWslDistro: null,
    localAccountRuntime: 'auto',
    localAccountRuntimeDefaultedToAutoForAllUsers: true,
    localAccountWslDistro: null,
    localWindowsRuntimeDefault: { kind: 'windows-host' },
    // Why: prefer modern PowerShell when installed, falling back to inbox Windows PowerShell.
    terminalWindowsPowerShellImplementation: 'auto',
    terminalMouseHideWhileTyping: false,
    terminalQuickCommands: getDefaultTerminalQuickCommands(),
    // Why: opt-in only, matching Ghostty's default (upgrades never enable it unexpectedly).
    terminalFocusFollowsMouse: false,
    // Why: xterm's default; turning it off keeps a scrolled-up reading position while typing.
    terminalScrollOnUserInput: true,
    terminalScrollbarWidth: DEFAULT_TERMINAL_SCROLLBAR_WIDTH,
    terminalScrollbarAlwaysVisible: false,
    windowBackgroundBlur: false,
    reduceVisualEffects: false,
    minimizeToTrayOnClose: false,
    // Why: default-on everywhere so it round-trips across platforms; only darwin acts on it.
    showMenuBarIcon: true,
    terminalClipboardOnSelect: false,
    // Trim only the shared leading-space gutter, preserving relative indentation.
    terminalCopyTrimsGutter: true,
    // Default OSC52 supports Zellij/tmux/nvim with queries disabled and capped writes; the stamp migrates persisted false once in both Electron and web localStorage stores.
    terminalAllowOsc52Clipboard: true,
    terminalAllowOsc52ClipboardDefaultedOnForAllUsers: true,
    claudeAgentTeamsMode: 'off',
    terminalScrollbackRows: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
    httpProxyUrl: '',
    httpProxyBypassRules: '',
    nodeDistMirrorUrl: '',
    electronHttp1CompatibilityMode: false,
    openLinksInApp: false,
    localhostWorktreeLabelsEnabled: false,
    openLinksInAppPreferencePrompted: false,
    openLinksInAppModifierInverts: false,
    openLinksInAppInBackground: false,
    terminalLinkActionPopoverEnabled: true,
    terminalLinkClickBehavior: 'actions',
    terminalUrlMiddleClickBehavior: 'open',
    browserExtensionsEnabled: true,
    agentDefaultSurface: 'terminal',
    nativeChatResumeWorkOnRestart: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
    nativeChatIdleCompaction: true,
    nativeChatInlineVisuals: true,
    nativeChatLinkPreviews: true,
    nativeChatOpenedPullRequests: true,
    nativeChatScrollToLatestOnSend: true,
    nativeChatTurnDiffSummary: true,
    nativeChatInheritShellEnvironment: true,
    nativeChatShellEnvironmentVariables: [],
    nativeChatSessionOptions: {},
    // New chats of agents on their own settings; others start in their agent permission.
    nativeChatPermissionMode: 'full-access',
    openInApplications: [...DEFAULT_OPEN_IN_APPLICATIONS],
    rightSidebarOpenByDefault: true,
    showGitIgnoredFiles: true,
    followSymlinkedDirectories: false,
    sourceControlViewMode: 'list',
    sourceControlGroupOrder: DEFAULT_SOURCE_CONTROL_GROUP_ORDER,
    sourceControlCompareAgainstUpstream: false,
    prAutoRefresh: 'default',
    showTitlebarAppName: true,
    linuxTilingWindowMode: false,
    showTasksButton: true,
    showAutomationsButton: true,
    artifactsEnabled: true,
    // New profiles only; stored profiles without the key load as false (normalizeLoadedGlobalSettings).
    artifactSharingEnabled: true,
    agentSkillSharingEnabled: false,
    nestedWorkerMaxDepth: NESTED_WORKER_MAX_DEPTH_DEFAULT,
    nestedWorkerMaxDepthDefaultedToFour: true,
    orchestrationWorkerAutoReleaseEnabled: true,
    orchestrationCoordinatorApprovalsEnabled: false,
    showArtifactsButton: false,
    showSkillsButton: false,
    showPluginsButton: false,
    // New profiles only; saved profiles without a choice keep it shown (keepMobileButtonForExistingProfiles).
    showMobileButton: false,
    showPinnedWorktreesInGroups: false,
    ctrlTabOrderMode: 'mru',
    // Why: Orca-first keeps core shortcuts working from a focused terminal; TUI-ownership users opt in.
    terminalShortcutPolicy: 'orca-first',
    floatingTerminalEnabled: false,
    browserClientHostedRemoteEnabled: true,
    antigravityServerAutoUpdateEnabled: true,
    floatingTerminalDefaultedForAllUsers: true,
    floatingTerminalCwd: '~',
    floatingTerminalTrustedCwds: [],
    floatingTerminalCwdMigratedToAppWorkspace: true,
    floatingTerminalTriggerLocation: 'floating-button',
    notifications: args.notifications,
    diffDefaultView: 'inline',
    diffGuessFileEncoding: true,
    diffFileEncoding: 'utf8',
    diffWordWrap: false,
    diffShowWhitespace: false,
    diffCollapseUnchangedRegions: false,
    combinedDiffFileTreeVisibleByDefault: false,
    prBotAuthorOverrides: [],
    promptCacheTimerEnabled: false,
    promptCacheTtlMs: 300_000,
    codexManagedAccounts: [],
    activeCodexManagedAccountId: null,
    activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} },
    claudeManagedAccounts: [],
    providerAccountOrder: {},
    activeClaudeManagedAccountId: null,
    terminalScopeHistoryByWorktree: true,
    terminalHiddenViewParking: true,
    // Default-on kill switches use !== false so older persisted settings retain behavior.
    terminalSshViewParking: true,
    terminalHiddenWorktreeRetentionBudget: true,
    browserGuestWorktreeRetentionBudget: true,
    browserMemorySaverHours: DEFAULT_BROWSER_MEMORY_SAVER_HOURS,
    agentBrowserUseEnabled: true,
    giteaApiBaseUrl: null,
    terminalMainSideEffectAuthority: true,
    terminalHiddenDeliveryGate: true,
    terminalModelQueryAuthority: true,
    terminalHiddenOutputTailReplay: true,
    defaultTuiAgent: null,
    disabledTuiAgents: [...DEFAULT_DISABLED_TUI_AGENTS],
    pluginSystemEnabled: true,
    pluginSystemDefaultedOn: true,
    disabledPlugins: [],
    pluginConsents: {},
    devPluginPaths: [],
    claudeAgentTeamsDefaultDisabledMigrated: true,
    sshRemoteCliControlExistingHostsMigrated: true,
    skipDeleteWorktreeConfirm: false,
    alwaysForceDeleteWorktrees: false,
    alwaysForceDeletePreservedBranches: false,
    skipCloseTerminalWithRunningProcessConfirm: false,
    skipDeleteAutomationConfirm: false,
    skipDeleteArtifactConfirm: false,
    skipDeleteChatConfirm: false,
    skipCodexRateLimitResetConfirm: false,
    skipClaudeRateLimitResetConfirm: false,
    defaultTaskViewPreset: 'all',
    defaultTaskSource: 'github',
    visibleTaskProviders: [...TASK_PROVIDERS],
    visibleTaskProvidersDefaultedForJira: true,
    defaultRepoSelection: null,
    defaultLinearTeamSelection: null,
    opencodeSessionCookie: '',
    opencodeWorkspaceId: '',
    minimaxGroupId: '',
    minimaxUsageModels: 'general',
    minimaxEndpoint: 'overseas',
    zcodePlanSite: 'zai',
    geminiCliOAuthEnabled: false,
    claudeOAuthUsageEnabled: true,
    agentCmdOverrides: {},
    // Arguments hold only the user's own text; the permission flag comes from the choice below.
    agentDefaultArgs: {},
    agentLaunchChoices: {},
    agentDefaultEnv: {},
    agentYoloDefaultsMigrated: true,
    agentPermissionDefault: 'full-access',
    agentPermissionOverrides: {},
    agentStatusHooksEnabled: true,
    claudeSubagentNavigationEnabled: true,
    agentWorkspaceTrustEnabled: true,
    agentWorkspaceTrustExistingReposMigrated: true,
    codexTerminalServerIsolation: true,
    codexSharedServerWarning: true,
    tabAutoGenerateTitle: false,
    confirmClosePinnedTab: true,
    editorPreviewTabsEnabled: true,
    keepComputerAwakeWhileAgentsRun: false,
    // Why: 'auto' probes keyboard layout so non-US users can type Option chars like @/€/[ out of the box (issue #903). See src/renderer/src/lib/keyboard-layout/*.
    terminalMacOptionAsAlt: 'auto',
    terminalMacOptionAsAltMigrated: false,
    terminalJISYenToBackslash: false,
    experimentalMobile: false,
    mobileEmulatorEnabled: true,
    botsEnabled: true,
    mobileEmulatorDefaultDeviceUdid: null,
    androidSdkPath: null,
    // Why: indefinite hold — the "Restore" banner is the explicit return action, no wall-clock guess. See docs/mobile-fit-hold.md.
    mobileAutoRestoreFitMs: null,
    // Why: Anywhere (Relay + local) is the default; local-only is written only on explicit same-network choice.
    mobilePairingConnectionMode: 'automatic',
    mobilePairingCustomAddress: null,
    mobilePairingCustomAddresses: [],
    machineName: '',
    ...DEFAULT_EXPERIMENTAL_SETTINGS,
    compactWorktreeCards: false,
    // Why: local desktop stays the default until the user picks a saved runtime environment.
    activeRuntimeEnvironmentId: null,
    // Why: null keeps Automatic host selection (follow active workspace) until the user pins a default host.
    defaultWorktreeHostId: null,
    // Why: hydrate a stable empty shape so renderer optional-chained reads never hit undefined.
    githubProjects: { pinned: [], recent: [], lastViewByProject: {}, activeProject: null },
    // Why: keep agent/model maps empty so first use follows the default agent's model, not a frozen stale choice.
    commitMessageAi: getDefaultCommitMessageAiSettings(),
    sourceControlAi: getDefaultSourceControlAiSettings(),
    voice: args.voice,
    voiceDictationModeDefaultedToAuto: true
  }
}
