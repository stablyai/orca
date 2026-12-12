import { z } from 'zod'
import type { SettingRule } from './settings-sync-schemas'

export type GlobalRuleDeps = {
  readonly finiteNumber: (min: number, max: number) => z.ZodTypeAny
  readonly boundedString: (max: number) => z.ZodTypeAny
  readonly hexColorString: z.ZodString
  readonly colorOverridesSchema: z.ZodTypeAny
  readonly notificationsPortableSchema: z.ZodTypeAny
  readonly voicePortableSchema: z.ZodTypeAny
  readonly sourceControlAiPortableSchema: z.ZodTypeAny
  readonly commitMessageAiPortableSchema: z.ZodTypeAny
  readonly nativeChatAppearancePortableSchema: z.ZodTypeAny
  readonly nativeChatProvidersPortableSchema: z.ZodTypeAny
  readonly newTabMenuLayoutSchema: z.ZodTypeAny
  readonly isAllowedUiLanguage: (value: string) => boolean
  readonly appIconIds: ReadonlySet<string>
  readonly taskProviderIds: ReadonlySet<string>
  readonly gitDiffEncodingIds: ReadonlySet<string>
  readonly tuiAgentIds: ReadonlySet<string>
  readonly maxCustomThemes: number
}

// Strict allowlist of non-executable, portable GlobalSettings keys.
// Excluded by design: paths, shells/WSL, accounts/tokens/secrets, proxy, permissions/trust,
// plugin grants, telemetry, hardware/power/compositing, update/security posture,
// destructive cleanup/confirmation bypasses, consent-gated toggles, and arbitrary command surfaces.
export function buildPortableGlobalSettingRules(deps: GlobalRuleDeps): Record<string, SettingRule> {
  const {
    finiteNumber,
    boundedString,
    hexColorString,
    colorOverridesSchema,
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    nativeChatAppearancePortableSchema,
    nativeChatProvidersPortableSchema,
    newTabMenuLayoutSchema,
    isAllowedUiLanguage,
    appIconIds,
    taskProviderIds,
    gitDiffEncodingIds,
    tuiAgentIds,
    maxCustomThemes
  } = deps

  return {
    // --- appearance ---
    theme: { category: 'appearance', schema: z.enum(['system', 'dark', 'light']) },
    uiLanguage: { category: 'appearance', schema: z.string().refine(isAllowedUiLanguage) },
    leftSidebarAppearanceMode: {
      category: 'appearance',
      schema: z.enum(['default', 'match-terminal', 'tinted'])
    },
    leftSidebarTintColor: { category: 'appearance', schema: hexColorString },
    leftSidebarTintOpacity: { category: 'appearance', schema: finiteNumber(0, 1) },
    appIcon: { category: 'appearance', schema: z.string().refine((v) => appIconIds.has(v)) },
    showTitlebarAppName: { category: 'appearance', schema: z.boolean() },
    showTasksButton: { category: 'appearance', schema: z.boolean() },
    showAutomationsButton: { category: 'appearance', schema: z.boolean() },
    showArtifactsButton: { category: 'appearance', schema: z.boolean() },
    showSkillsButton: { category: 'appearance', schema: z.boolean() },
    showPluginsButton: { category: 'appearance', schema: z.boolean() },
    showMobileButton: { category: 'appearance', schema: z.boolean() },
    showPinnedWorktreesInGroups: { category: 'appearance', schema: z.boolean() },
    compactWorktreeCards: { category: 'appearance', schema: z.boolean() },
    worktreeCardDetailsRow: { category: 'appearance', schema: z.boolean() },
    appRailAutoHide: { category: 'appearance', schema: z.boolean() },
    ctrlTabOrderMode: { category: 'appearance', schema: z.enum(['mru', 'sequential']) },
    floatingTerminalEnabled: { category: 'appearance', schema: z.boolean() },
    floatingTerminalTriggerLocation: {
      category: 'appearance',
      schema: z.enum(['floating-button', 'status-bar'])
    },
    projectGroupingMode: { category: 'appearance', schema: z.enum(['repository', 'separate']) },

    // --- terminal ---
    terminalFontSize: { category: 'terminal', schema: finiteNumber(8, 48) },
    terminalLineHeight: { category: 'terminal', schema: finiteNumber(1, 3) },
    terminalLigatures: { category: 'terminal', schema: z.enum(['auto', 'on', 'off']) },
    terminalInlineImages: { category: 'terminal', schema: z.boolean() },
    terminalDroppedImagesPreview: { category: 'terminal', schema: z.boolean() },
    terminalCursorStyle: { category: 'terminal', schema: z.enum(['bar', 'block', 'underline']) },
    terminalCursorBlink: { category: 'terminal', schema: z.boolean() },
    terminalCursorOpacity: { category: 'terminal', schema: finiteNumber(0, 1) },
    terminalThemeDark: { category: 'terminal', schema: boundedString(120) },
    terminalThemeLight: { category: 'terminal', schema: boundedString(120) },
    terminalUseSeparateLightTheme: { category: 'terminal', schema: z.boolean() },
    terminalCustomThemes: {
      category: 'terminal',
      schema: z.array(z.unknown()).max(maxCustomThemes)
    },
    terminalColorOverrides: { category: 'terminal', schema: colorOverridesSchema },
    terminalColorOverridesLight: { category: 'terminal', schema: colorOverridesSchema },
    terminalBoldBrightColors: { category: 'terminal', schema: z.boolean() },
    terminalDividerColorDark: { category: 'terminal', schema: hexColorString.or(z.literal('')) },
    terminalDividerColorLight: { category: 'terminal', schema: hexColorString.or(z.literal('')) },
    terminalDividerThicknessPx: { category: 'terminal', schema: finiteNumber(1, 12) },
    terminalInactivePaneOpacity: { category: 'terminal', schema: finiteNumber(0.1, 1) },
    terminalActivePaneOpacity: { category: 'terminal', schema: finiteNumber(0.1, 1) },
    terminalPaneOpacityTransitionMs: { category: 'terminal', schema: finiteNumber(0, 2000) },
    terminalMinimumContrastRatio: { category: 'terminal', schema: finiteNumber(1, 21) },
    terminalPaddingX: { category: 'terminal', schema: finiteNumber(0, 64) },
    terminalPaddingY: { category: 'terminal', schema: finiteNumber(0, 64) },
    terminalMouseHideWhileTyping: { category: 'terminal', schema: z.boolean() },
    terminalWordSeparator: { category: 'terminal', schema: boundedString(64) },
    terminalFocusFollowsMouse: { category: 'terminal', schema: z.boolean() },
    terminalScrollOnUserInput: { category: 'terminal', schema: z.boolean() },
    terminalCopyTrimsGutter: { category: 'terminal', schema: z.boolean() },
    terminalScrollbackRows: {
      category: 'terminal',
      schema: z.number().int().min(1_000).max(50_000)
    },
    terminalScopeHistoryByWorktree: { category: 'terminal', schema: z.boolean() },
    terminalLinkActionPopoverEnabled: { category: 'terminal', schema: z.boolean() },
    terminalLinkClickBehavior: {
      category: 'terminal',
      schema: z.enum(['actions', 'open', 'none'])
    },
    terminalUrlMiddleClickBehavior: {
      category: 'terminal',
      schema: z.enum(['open', 'actions', 'none'])
    },
    terminalRemotePredictiveEcho: {
      category: 'terminal',
      schema: z.enum(['auto', 'always', 'off'])
    },
    terminalRemotePredictiveEchoStyle: {
      category: 'terminal',
      schema: z.enum(['underline', 'dim', 'none'])
    },
    tabAutoGenerateTitle: { category: 'terminal', schema: z.boolean() },

    // --- editor ---
    editorAutoSave: { category: 'editor', schema: z.boolean() },
    editorAutoSaveDelayMs: { category: 'editor', schema: finiteNumber(100, 60_000) },
    editorFormatOnSave: { category: 'editor', schema: z.boolean() },
    editorInsertFinalNewline: { category: 'editor', schema: z.boolean() },
    editorMinimapEnabled: { category: 'editor', schema: z.boolean() },
    editorInlineBlame: { category: 'editor', schema: z.boolean() },
    editorWordWrap: { category: 'editor', schema: z.boolean() },
    editorPreviewTabsEnabled: { category: 'editor', schema: z.boolean() },
    editorFontSize: { category: 'editor', schema: finiteNumber(8, 48) },
    editorFontWeight: { category: 'editor', schema: finiteNumber(100, 900) },
    editorLineHeight: { category: 'editor', schema: finiteNumber(1, 3) },
    editorLigatures: { category: 'editor', schema: z.enum(['auto', 'on', 'off']) },
    richMarkdownSpellcheckEnabled: { category: 'editor', schema: z.boolean() },
    markdownDefaultViewMode: { category: 'editor', schema: z.enum(['source', 'rich']) },
    markdownReviewToolsEnabled: { category: 'editor', schema: z.boolean() },
    showGitIgnoredFiles: { category: 'editor', schema: z.boolean() },
    diffDefaultView: { category: 'editor', schema: z.enum(['inline', 'side-by-side']) },
    diffGuessFileEncoding: { category: 'editor', schema: z.boolean() },
    diffFileEncoding: {
      category: 'editor',
      schema: z.string().refine((v) => gitDiffEncodingIds.has(v))
    },
    diffWordWrap: { category: 'editor', schema: z.boolean() },
    diffShowWhitespace: { category: 'editor', schema: z.boolean() },
    diffCollapseUnchangedRegions: { category: 'editor', schema: z.boolean() },
    combinedDiffFileTreeVisibleByDefault: { category: 'editor', schema: z.boolean() },
    sourceControlViewMode: { category: 'editor', schema: z.enum(['list', 'tree']) },
    sourceControlGroupOrder: {
      category: 'editor',
      schema: z.enum(['changes-first', 'staged-first', 'untracked-first'])
    },
    sourceControlCompareAgainstUpstream: { category: 'editor', schema: z.boolean() },
    prAutoRefresh: { category: 'editor', schema: z.enum(['default', 'reduced', 'minimal', 'off']) },
    prBotAuthorOverrides: { category: 'editor', schema: z.array(boundedString(80)).max(200) },
    autoRenameBranchFromWork: { category: 'editor', schema: z.boolean() },
    branchPrefix: { category: 'editor', schema: z.enum(['git-username', 'custom', 'none']) },
    branchPrefixCustom: { category: 'editor', schema: boundedString(64) },
    jiraIssueKeyCasing: { category: 'editor', schema: z.enum(['lowercase', 'preserve']) },
    refreshLocalBaseRefOnWorktreeCreate: { category: 'editor', schema: z.boolean() },

    // --- agents ---
    agentDefaultSurface: { category: 'agents', schema: z.enum(['terminal', 'chat']) },
    agentDefaultSurfaceChosen: { category: 'agents', schema: z.boolean() },
    nativeChatProviders: { category: 'agents', schema: nativeChatProvidersPortableSchema },
    nativeChatAppearance: { category: 'agents', schema: nativeChatAppearancePortableSchema },
    nativeChatAutoName: { category: 'agents', schema: z.boolean() },
    antigravityChatNaming: { category: 'agents', schema: z.boolean() },
    nativeChatScrollToLatestOnSend: { category: 'agents', schema: z.boolean() },
    nativeChatTurnDiffSummary: { category: 'agents', schema: z.boolean() },
    nativeChatCiResultLines: { category: 'agents', schema: z.boolean() },
    nativeChatMarkNewMessages: { category: 'agents', schema: z.boolean() },
    nativeChatComposerMarkdown: { category: 'agents', schema: z.boolean() },
    nativeChatComposerSpellcheck: { category: 'agents', schema: z.boolean() },
    nativeChatPromptSuggestions: { category: 'agents', schema: z.boolean() },
    nativeChatComposerDetails: { category: 'agents', schema: z.boolean() },
    nativeChatResumeWorkOnRestart: { category: 'agents', schema: z.boolean() },
    nativeChatQueueFollowUps: { category: 'agents', schema: z.boolean() },
    nativeChatInlineVisuals: { category: 'agents', schema: z.boolean() },
    nativeChatLinkPreviews: { category: 'agents', schema: z.boolean() },
    nativeChatOpenedPullRequests: { category: 'agents', schema: z.boolean() },
    nativeChatAutoContinueAfterUsageLimit: { category: 'agents', schema: z.boolean() },
    nativeChatIdleStopMinutes: { category: 'agents', schema: finiteNumber(0, 1440) },
    nativeChatIdleCompaction: { category: 'agents', schema: z.boolean() },
    defaultTuiAgent: {
      category: 'agents',
      schema: z.union([z.null(), z.literal('blank'), z.string().refine((v) => tuiAgentIds.has(v))])
    },
    disabledTuiAgents: {
      category: 'agents',
      schema: z.array(z.string().refine((v) => tuiAgentIds.has(v))).max(50)
    },
    codexSharedServerWarning: { category: 'agents', schema: z.boolean() },
    promptCacheTimerEnabled: { category: 'agents', schema: z.boolean() },
    promptCacheTtlMs: {
      category: 'agents',
      schema: z.union([z.literal(300_000), z.literal(3_600_000)])
    },
    sourceControlAi: { category: 'agents', schema: sourceControlAiPortableSchema },
    commitMessageAi: { category: 'agents', schema: commitMessageAiPortableSchema },

    // --- workflows ---
    confirmClosePinnedTab: { category: 'workflows', schema: z.boolean() },
    defaultTaskViewPreset: {
      category: 'workflows',
      schema: z.enum(['all', 'issues', 'review', 'my-issues', 'my-prs', 'prs'])
    },
    defaultTaskSource: {
      category: 'workflows',
      schema: z.string().refine((v) => taskProviderIds.has(v))
    },
    visibleTaskProviders: {
      category: 'workflows',
      schema: z.array(z.string().refine((v) => taskProviderIds.has(v))).max(16)
    },
    openLinksInApp: { category: 'workflows', schema: z.boolean() },
    openLinksInAppInBackground: { category: 'workflows', schema: z.boolean() },
    openLinksInAppModifierInverts: { category: 'workflows', schema: z.boolean() },
    localhostWorktreeLabelsEnabled: { category: 'workflows', schema: z.boolean() },
    browserMemorySaverHours: { category: 'workflows', schema: finiteNumber(1, 168) },
    browserGuestWorktreeRetentionBudget: { category: 'workflows', schema: z.boolean() },
    newTabMenuLayout: { category: 'workflows', schema: newTabMenuLayoutSchema },
    floatingTerminalNewTabMenuLayout: { category: 'workflows', schema: newTabMenuLayoutSchema },
    notifications: { category: 'workflows', schema: notificationsPortableSchema },
    voice: { category: 'workflows', schema: voicePortableSchema },
    experimentalPet: { category: 'workflows', schema: z.boolean() },
    experimentalActivity: { category: 'workflows', schema: z.boolean() },
    experimentalAgentDashboardPopout: { category: 'workflows', schema: z.boolean() },
    experimentalAgentDashboardMode: {
      category: 'workflows',
      schema: z.enum(['in-window', 'popout'])
    },
    experimentalAgentDashboardShowIdle: { category: 'workflows', schema: z.boolean() },
    experimentalOrchestrationPanel: { category: 'workflows', schema: z.boolean() },
    experimentalAppRail: { category: 'workflows', schema: z.boolean() },
    experimentalActivityCenter: { category: 'workflows', schema: z.boolean() },
    experimentalAgentHibernation: { category: 'workflows', schema: z.boolean() },
    agentHibernationIdleMs: { category: 'workflows', schema: finiteNumber(60_000, 86_400_000) },
    experimentalNewWorktreeCardStyle: { category: 'workflows', schema: z.boolean() },
    experimentalWorktreeCardV2: { category: 'workflows', schema: z.boolean() },

    // --- keybindings ---
    terminalShortcutPolicy: {
      category: 'keybindings',
      schema: z.enum(['orca-first', 'terminal-first'])
    }
  }
}

/**
 * OS-scoped settings synced inside `platformSettings.<os>` so Mac, Windows, and Linux ergonomics
 * sync faithfully across same-OS devices without clobbering other platforms.
 */
export function buildPlatformSettingRules(
  finiteNumber: (min: number, max: number) => z.ZodTypeAny
): Record<string, SettingRule> {
  return {
    terminalScrollSensitivity: { category: 'terminal', schema: finiteNumber(0.1, 20) },
    terminalFastScrollSensitivity: { category: 'terminal', schema: finiteNumber(0.1, 30) },
    terminalTuiScrollSensitivity: { category: 'terminal', schema: finiteNumber(0.1, 20) },
    terminalClipboardOnSelect: { category: 'terminal', schema: z.boolean() },
    terminalMacOptionAsAlt: {
      category: 'terminal',
      schema: z.enum(['auto', 'true', 'false', 'left', 'right'])
    },
    terminalJISYenToBackslash: { category: 'terminal', schema: z.boolean() },
    primarySelectionMiddleClickPaste: { category: 'terminal', schema: z.boolean() },
    terminalFontWeight: { category: 'terminal', schema: finiteNumber(100, 900) },
    editorEndOfLine: { category: 'editor', schema: z.enum(['auto', 'lf', 'crlf']) }
  }
}
