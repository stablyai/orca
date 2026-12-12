import type {
  SettingsSyncFieldPath,
  SettingsSyncKeybindingBucketName,
  SettingsSyncPlatformBucket
} from './settings-sync-types'
import { getAllowlistSchemas } from './settings-sync-schemas'
import { deepEqualSyncValue } from './settings-sync-canonical'
import {
  mergeCustomThemesThreeWay,
  mergeDictationTermsThreeWay,
  mergeStringSetThreeWay,
  SET_MERGE_SETTINGS_KEYS,
  SET_MERGE_UI_KEYS
} from './settings-sync-semantic-merge'

const SETTING_LABELS: Record<string, string> = {
  theme: 'Color theme',
  uiLanguage: 'Display language',
  leftSidebarAppearanceMode: 'Sidebar appearance',
  leftSidebarTintColor: 'Sidebar tint color',
  leftSidebarTintOpacity: 'Sidebar tint opacity',
  appIcon: 'App icon',
  showTitlebarAppName: 'Show app name in title bar',
  showTasksButton: 'Show Tasks button',
  showAutomationsButton: 'Show Automations button',
  showArtifactsButton: 'Show Artifacts button',
  showSkillsButton: 'Show Skills button',
  showPluginsButton: 'Show Plugins button',
  showMobileButton: 'Show Mobile button',
  showPinnedWorktreesInGroups: 'Show pinned workspaces in groups',
  compactWorktreeCards: 'Compact workspace cards',
  worktreeCardDetailsRow: 'Workspace card details row',
  appRailAutoHide: 'Auto-hide app rail',
  ctrlTabOrderMode: 'Ctrl+Tab switching order',
  floatingTerminalEnabled: 'Floating terminal',
  floatingTerminalTriggerLocation: 'Floating terminal trigger',
  projectGroupingMode: 'Project grouping mode',
  terminalFontSize: 'Terminal font size',
  terminalFontWeight: 'Terminal font weight',
  terminalLineHeight: 'Terminal line height',
  terminalScrollSensitivity: 'Terminal scroll sensitivity',
  terminalFastScrollSensitivity: 'Terminal fast scroll sensitivity',
  terminalTuiScrollSensitivity: 'TUI scroll sensitivity',
  terminalLigatures: 'Terminal ligatures',
  terminalInlineImages: 'Terminal inline images',
  terminalDroppedImagesPreview: 'Dropped image preview',
  terminalCursorStyle: 'Terminal cursor style',
  terminalCursorBlink: 'Terminal cursor blink',
  terminalCursorOpacity: 'Terminal cursor opacity',
  terminalThemeDark: 'Dark terminal theme',
  terminalThemeLight: 'Light terminal theme',
  terminalUseSeparateLightTheme: 'Separate light terminal theme',
  terminalCustomThemes: 'Custom terminal themes',
  terminalColorOverrides: 'Dark terminal color overrides',
  terminalColorOverridesLight: 'Light terminal color overrides',
  terminalBoldBrightColors: 'Bold bright colors',
  terminalDividerColorDark: 'Dark pane divider color',
  terminalDividerColorLight: 'Light pane divider color',
  terminalDividerThicknessPx: 'Pane divider thickness',
  terminalInactivePaneOpacity: 'Inactive pane opacity',
  terminalActivePaneOpacity: 'Active pane opacity',
  terminalPaneOpacityTransitionMs: 'Pane opacity transition',
  terminalMinimumContrastRatio: 'Minimum contrast ratio',
  terminalPaddingX: 'Terminal horizontal padding',
  terminalPaddingY: 'Terminal vertical padding',
  terminalMouseHideWhileTyping: 'Hide mouse while typing',
  terminalWordSeparator: 'Terminal word separators',
  terminalFocusFollowsMouse: 'Focus follows mouse',
  terminalScrollOnUserInput: 'Scroll on input',
  terminalClipboardOnSelect: 'Copy on select',
  terminalCopyTrimsGutter: 'Trim gutter on copy',
  terminalScrollbackRows: 'Scrollback lines',
  terminalScopeHistoryByWorktree: 'Scope history by workspace',
  terminalLinkActionPopoverEnabled: 'Link action popover',
  terminalLinkClickBehavior: 'Terminal link click behavior',
  terminalUrlMiddleClickBehavior: 'Terminal URL middle-click',
  terminalRemotePredictiveEcho: 'Remote predictive echo',
  terminalRemotePredictiveEchoStyle: 'Predictive echo style',
  terminalMacOptionAsAlt: 'Option key as Meta (macOS)',
  terminalJISYenToBackslash: 'JIS Yen key as backslash',
  primarySelectionMiddleClickPaste: 'Middle-click paste',
  terminalShortcutPolicy: 'Terminal shortcut priority',
  tabAutoGenerateTitle: 'Auto-generate tab titles',
  editorAutoSave: 'Editor auto-save',
  editorAutoSaveDelayMs: 'Auto-save delay',
  editorFormatOnSave: 'Format on save',
  editorInsertFinalNewline: 'Insert final newline',
  editorEndOfLine: 'End of line sequence',
  editorMinimapEnabled: 'Editor minimap',
  editorInlineBlame: 'Inline Git blame',
  editorWordWrap: 'Editor word wrap',
  editorPreviewTabsEnabled: 'Preview tabs',
  editorFontSize: 'Editor font size',
  editorFontWeight: 'Editor font weight',
  editorLineHeight: 'Editor line height',
  editorLigatures: 'Editor ligatures',
  richMarkdownSpellcheckEnabled: 'Markdown spellcheck',
  markdownDefaultViewMode: 'Default Markdown view',
  markdownReviewToolsEnabled: 'Markdown review tools',
  showGitIgnoredFiles: 'Show gitignored files',
  diffDefaultView: 'Default diff view',
  diffGuessFileEncoding: 'Auto-detect diff encoding',
  diffFileEncoding: 'Diff file encoding',
  diffWordWrap: 'Diff word wrap',
  diffShowWhitespace: 'Show whitespace in diffs',
  diffCollapseUnchangedRegions: 'Collapse unchanged diff regions',
  combinedDiffFileTreeVisibleByDefault: 'Show diff file tree by default',
  sourceControlViewMode: 'Source control view mode',
  sourceControlGroupOrder: 'Source control group order',
  sourceControlCompareAgainstUpstream: 'Compare against upstream',
  prAutoRefresh: 'PR auto-refresh cadence',
  prBotAuthorOverrides: 'PR bot author overrides',
  autoRenameBranchFromWork: 'Auto-rename branches from work',
  branchPrefix: 'Branch prefix mode',
  branchPrefixCustom: 'Custom branch prefix',
  jiraIssueKeyCasing: 'Jira issue key casing',
  refreshLocalBaseRefOnWorktreeCreate: 'Refresh base ref on workspace create',
  agentDefaultSurface: 'Default agent surface',
  nativeChatProviders: 'Agent surface overrides',
  nativeChatAppearance: 'Chat appearance',
  nativeChatAutoName: 'Auto-name chats',
  defaultTuiAgent: 'Default terminal agent',
  disabledTuiAgents: 'Hidden terminal agents',
  promptCacheTimerEnabled: 'Prompt cache timer',
  promptCacheTtlMs: 'Prompt cache TTL',
  sourceControlAi: 'Source control AI instructions',
  commitMessageAi: 'Commit message prompt',
  notifications: 'Notifications',
  voice: 'Dictation preferences',
  confirmClosePinnedTab: 'Confirm closing pinned tabs',
  defaultTaskViewPreset: 'Default Tasks preset',
  defaultTaskSource: 'Default task source',
  visibleTaskProviders: 'Visible task providers',
  browserMemorySaverHours: 'Browser tab sleep timeout',
  newTabMenuLayout: 'New tab menu layout',
  floatingTerminalNewTabMenuLayout: 'Floating terminal menu layout',
  statusBarVisible: 'Show status bar',
  statusBarItems: 'Status bar items',
  usagePercentageDisplay: 'Usage percentage display',
  statusBarUsageMode: 'Status bar usage layout',
  statusBarUsageFormat: 'Status bar usage format',
  worktreeCardProperties: 'Workspace card fields',
  workspaceStatuses: 'Workspace statuses',
  activityBarPosition: 'Activity bar position',
  activityBarOrder: 'Activity bar order',
  activityBarHidden: 'Hidden activity bar tabs',
  groupBy: 'Workspace grouping',
  sortBy: 'Workspace sorting',
  projectOrderBy: 'Project sorting',
  sidebarProjectsFirst: 'Show projects first in sidebar',
  hideSleepingWorkspaces: 'Hide sleeping workspaces',
  hideDefaultBranchWorkspace: 'Hide default branch workspace',
  alwaysShowDefaultBranchWorkspace: 'Always show default branch',
  petVisible: 'Show pet overlay',
  petSize: 'Pet overlay size',
  browserDefaultSearchEngine: 'Default browser search engine'
}

export function formatFieldPathId(path: SettingsSyncFieldPath): string {
  if (path.section === 'settings') {
    return path.subKey ? `settings.${path.key}.${path.subKey}` : `settings.${path.key}`
  }
  if (path.section === 'ui') {
    return `ui.${path.key}`
  }
  if (path.section === 'platformSettings') {
    return `platformSettings.${path.platform}.${path.key}`
  }
  return `keybindings.${path.bucket}:${path.actionId}`
}

export function humanizeSettingKey(key: string): string {
  if (Object.hasOwn(SETTING_LABELS, key)) {
    return SETTING_LABELS[key]!
  }
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .replace(/^\w/, (ch) => ch.toUpperCase())
}

export function labelForFieldPath(path: SettingsSyncFieldPath): string {
  if (path.section === 'settings') {
    const base = humanizeSettingKey(path.key)
    return path.subKey ? `${base} · ${humanizeSettingKey(path.subKey)}` : base
  }
  if (path.section === 'ui') {
    return humanizeSettingKey(path.key)
  }
  if (path.section === 'platformSettings') {
    const osTag =
      path.platform === 'darwin' ? 'macOS' : path.platform === 'win32' ? 'Windows' : 'Linux'
    return `${humanizeSettingKey(path.key)} (${osTag})`
  }
  const bucketTag =
    path.bucket === 'common'
      ? ''
      : ` (${path.bucket === 'mac' ? 'macOS' : path.bucket === 'windows' ? 'Windows' : 'Linux'})`
  return `Shortcut: ${path.actionId}${bucketTag}`
}

export function isOtherOsKeybindingBucket(
  bucket: SettingsSyncKeybindingBucketName,
  currentPlatform: SettingsSyncPlatformBucket | null
): boolean {
  if (bucket === 'common' || !currentPlatform) {
    return false
  }
  if (currentPlatform === 'darwin') {
    return bucket !== 'mac'
  }
  if (currentPlatform === 'win32') {
    return bucket !== 'windows'
  }
  return bucket !== 'linux'
}

export function getSyncKeyOptionsForIgnore(): { key: string; label: string }[] {
  const { uiRules, platformRules } = getAllowlistSchemas()
  return Object.entries(SETTING_LABELS)
    .map(([rawKey, label]) => ({
      key: Object.hasOwn(uiRules, rawKey)
        ? `ui.${rawKey}`
        : Object.hasOwn(platformRules, rawKey)
          ? `platformSettings.${rawKey}`
          : `settings.${rawKey}`,
      label
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export function classifyDiffKind(
  id: string,
  path: SettingsSyncFieldPath,
  localValue: unknown,
  remoteValue: unknown,
  baseValue: unknown,
  hasBase: boolean
): 'local-only' | 'remote-only' | 'conflict' {
  if (id === 'settings.terminalCustomThemes') {
    const out = mergeCustomThemesThreeWay({
      base: hasBase ? baseValue : [],
      local: localValue ?? [],
      remote: remoteValue ?? [],
      conflictPolicy: 'prefer-remote'
    })
    return out.conflict ? 'conflict' : out.remoteChanged ? 'remote-only' : 'local-only'
  }
  if (id === 'settings.voice.dictationTerms') {
    const out = mergeDictationTermsThreeWay({
      base: hasBase ? baseValue : [],
      local: localValue ?? [],
      remote: remoteValue ?? [],
      conflictPolicy: 'prefer-remote'
    })
    return out.conflict ? 'conflict' : out.remoteChanged ? 'remote-only' : 'local-only'
  }
  if (
    hasBase &&
    ((path.section === 'settings' && !path.subKey && SET_MERGE_SETTINGS_KEYS.has(path.key)) ||
      (path.section === 'ui' && SET_MERGE_UI_KEYS.has(path.key)))
  ) {
    const out = mergeStringSetThreeWay({
      key: path.key,
      base: baseValue,
      local: localValue,
      remote: remoteValue,
      conflictPolicy: 'prefer-remote'
    })
    return out.conflict ? 'conflict' : out.remoteChanged ? 'remote-only' : 'local-only'
  }
  if (hasBase) {
    const localChanged = !deepEqualSyncValue(localValue, baseValue)
    const remoteChanged = !deepEqualSyncValue(remoteValue, baseValue)
    if (localChanged && !remoteChanged) {
      return 'local-only'
    }
    if (!localChanged && remoteChanged) {
      return 'remote-only'
    }
    return 'conflict'
  }
  return localValue === undefined
    ? 'remote-only'
    : remoteValue === undefined
      ? 'local-only'
      : 'conflict'
}
