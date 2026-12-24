import type { GlobalSettings } from '../global-settings-types'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { normalizeUiLanguage } from '../../i18n/ui-language'

type ValueCheck = (value: unknown) => boolean
type StringSettingKey = {
  [K in keyof GlobalSettings]-?: NonNullable<GlobalSettings[K]> extends string ? K : never
}[keyof GlobalSettings]

const bool: ValueCheck = (value) => typeof value === 'boolean'
const text: ValueCheck = (value) => typeof value === 'string' && value.length <= 1_000
const range =
  (min: number, max: number): ValueCheck =>
  (value) =>
    typeof value === 'number' && value >= min && value <= max

/** Lists every member of the setting's union, so a new member fails typecheck until it is added. */
const oneOf =
  <K extends StringSettingKey>(_key: K) =>
  <const V extends readonly NonNullable<GlobalSettings[K]>[]>(
    ...values: [Exclude<NonNullable<GlobalSettings[K]>, V[number]>] extends [never] ? V : never
  ): ValueCheck =>
  (value) =>
    typeof value === 'string' && new Set<string>(values).has(value)

/**
 * The settings that live in settings.json. Everything else stays in the profile database.
 *
 * A key missing from the file means Orca's default, so do not list a setting that:
 * - names a path, command, environment variable, account, permission or secret (dotfiles are public,
 *   and whoever controls the file must not be able to run code);
 * - starts differently for new and existing profiles (NEW_PROFILE_COHORT_SEEDS);
 * - Orca itself changes (such as a last-used choice), or that changes a setting not listed here.
 */
const PORTABLE_SETTING_CHECKS = {
  // Appearance
  theme: oneOf('theme')('system', 'dark', 'light'),
  uiLanguage: (value) => typeof value === 'string' && normalizeUiLanguage(value) === value,
  appFontFamily: text,
  reduceVisualEffects: bool,
  showTitlebarAppName: bool,
  showTasksButton: bool,
  showAutomationsButton: bool,
  showArtifactsButton: bool,
  showSkillsButton: bool,
  showPinnedWorktreesInGroups: bool,
  compactWorktreeCards: bool,

  // Terminal
  terminalFontSize: range(4, 100),
  terminalFontFamily: text,
  terminalFontWeight: range(1, 1000),
  terminalFontWeightBold: range(1, 1000),
  terminalLineHeight: range(0.5, 5),
  terminalLigatures: oneOf('terminalLigatures')('auto', 'on', 'off'),
  terminalInlineImages: bool,
  terminalDroppedImagesPreview: bool,
  terminalCursorStyle: oneOf('terminalCursorStyle')('bar', 'block', 'underline'),
  terminalCursorBlink: bool,
  terminalCursorOpacity: range(0, 1),
  terminalThemeDark: text,
  terminalThemeLight: text,
  terminalUseSeparateLightTheme: bool,
  terminalDividerColorDark: text,
  terminalDividerColorLight: text,
  terminalDividerThicknessPx: range(0, 100),
  terminalInactivePaneOpacity: range(0, 1),
  terminalActivePaneOpacity: range(0, 1),
  terminalPaneOpacityTransitionMs: range(0, 10_000),
  terminalBackgroundOpacity: range(0, 1),
  terminalMinimumContrastRatio: range(1, 21),
  terminalPaddingX: range(0, 512),
  terminalPaddingY: range(0, 512),
  terminalScrollSensitivity: range(0.01, 100),
  terminalFastScrollSensitivity: range(0.01, 100),
  terminalTuiScrollSensitivity: range(0.01, 100),
  terminalScrollbackRows: range(0, 1_000_000),
  terminalScrollOnUserInput: bool,
  terminalMouseHideWhileTyping: bool,
  terminalFocusFollowsMouse: bool,
  terminalClipboardOnSelect: bool,
  terminalCopyTrimsGutter: bool,
  terminalWordSeparator: text,
  terminalShortcutPolicy: oneOf('terminalShortcutPolicy')('orca-first', 'terminal-first'),
  terminalScopeHistoryByWorktree: bool,
  terminalLinkClickBehavior: oneOf('terminalLinkClickBehavior')('actions', 'open', 'none'),
  terminalUrlMiddleClickBehavior: oneOf('terminalUrlMiddleClickBehavior')(
    'open',
    'actions',
    'none'
  ),

  // Editor, diffs and Markdown
  editorFontFamily: text,
  editorFontSize: range(4, 100),
  editorFontWeight: range(1, 1000),
  editorLineHeight: range(0, 200),
  editorLigatures: oneOf('editorLigatures')('auto', 'on', 'off'),
  codeFontSmoothing: oneOf('codeFontSmoothing')('grayscale', 'native'),
  editorAutoSave: bool,
  editorAutoSaveDelayMs: range(0, 3_600_000),
  editorFormatOnSave: bool,
  editorInsertFinalNewline: bool,
  editorEndOfLine: oneOf('editorEndOfLine')('auto', 'lf', 'crlf'),
  editorMinimapEnabled: bool,
  editorInlineBlame: bool,
  editorHighlightAmbiguousCharacters: bool,
  editorWordWrap: bool,
  editorPreviewTabsEnabled: bool,
  richMarkdownSpellcheckEnabled: bool,
  markdownDefaultViewMode: oneOf('markdownDefaultViewMode')('source', 'rich'),
  markdownReviewToolsEnabled: bool,
  diffDefaultView: oneOf('diffDefaultView')('inline', 'side-by-side'),
  diffWordWrap: bool,
  diffShowWhitespace: bool,
  diffCollapseUnchangedRegions: bool,
  combinedDiffFileTreeVisibleByDefault: bool,

  // Files, source control and tasks
  showGitIgnoredFiles: bool,
  followSymlinkedDirectories: bool,
  sourceControlViewMode: oneOf('sourceControlViewMode')('list', 'tree'),
  sourceControlGroupOrder: oneOf('sourceControlGroupOrder')(
    'changes-first',
    'staged-first',
    'untracked-first'
  ),
  sourceControlCompareAgainstUpstream: bool,
  branchPrefix: oneOf('branchPrefix')('git-username', 'custom', 'none'),
  branchPrefixCustom: text,
  jiraIssueKeyCasing: oneOf('jiraIssueKeyCasing')('lowercase', 'preserve'),
  autoRenameBranchFromWork: bool,
  refreshLocalBaseRefOnWorktreeCreate: bool,
  prAutoRefresh: oneOf('prAutoRefresh')('default', 'off', 'reduced', 'minimal'),

  // Tabs, links and confirmations
  ctrlTabOrderMode: oneOf('ctrlTabOrderMode')('mru', 'sequential'),
  confirmClosePinnedTab: bool,
  tabAutoGenerateTitle: bool,
  openLinksInApp: bool,
  openLinksInAppInBackground: bool,
  openLinksInAppModifierInverts: bool,
  skipDeleteWorktreeConfirm: bool,
  skipCloseTerminalWithRunningProcessConfirm: bool,
  skipDeleteAutomationConfirm: bool,
  skipDeleteArtifactConfirm: bool,
  skipDeleteChatConfirm: bool,

  // Agents and chat
  defaultTuiAgent: (value) =>
    value === null || value === 'blank' || (typeof value === 'string' && isTuiAgent(value)),
  agentDefaultSurface: oneOf('agentDefaultSurface')('chat', 'terminal'),
  nativeChatAutoName: bool,
  nativeChatScrollToLatestOnSend: bool,
  nativeChatTurnDiffSummary: bool,
  nativeChatCiResultLines: bool,
  nativeChatInlineVisuals: bool,
  nativeChatLinkPreviews: bool,
  nativeChatLinkBareGitHubReferences: bool,
  nativeChatOpenedPullRequests: bool,
  nativeChatComposerSpellcheck: bool,
  nativeChatPromptSuggestions: bool,
  nativeChatPromptSuggestionsFallback: bool
} as const satisfies { readonly [K in keyof GlobalSettings]?: ValueCheck }

export type PortableSettingKey = keyof typeof PORTABLE_SETTING_CHECKS

export function isPortableSettingKey(key: string): key is PortableSettingKey {
  return Object.hasOwn(PORTABLE_SETTING_CHECKS, key)
}

export const PORTABLE_SETTING_KEYS: readonly PortableSettingKey[] =
  Object.keys(PORTABLE_SETTING_CHECKS).filter(isPortableSettingKey)

export function isValidPortableSetting(key: PortableSettingKey, value: unknown): boolean {
  return PORTABLE_SETTING_CHECKS[key](value)
}
