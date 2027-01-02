import type { GlobalSettings } from '../global-settings-types'
import { isEditorRulers } from '../../editor/editor-rulers'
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

type PortableSetting = {
  /** Its name in settings.json. */
  name: string
  check: ValueCheck
  words?: FileWords
}
/** Where the file says a value differently from the rest of Orca. */
type FileWords = { toFile: (value: unknown) => unknown; fromFile: (value: unknown) => unknown }

const invert = (value: unknown): unknown => (typeof value === 'boolean' ? !value : value)
/** For a `skip…` setting: in the file, true always means the behavior is on. */
const INVERTED: FileWords = { toFile: invert, fromFile: invert }

/** Pairs of Orca's value and the file's word for it. Other values are the same in both. */
function words(...pairs: readonly (readonly [string | null, string])[]): FileWords {
  return {
    toFile: (value) => pairs.find(([own]) => own === value)?.[1] ?? value,
    fromFile: (value) => {
      const pair = pairs.find(([, word]) => word === value)
      if (pair) {
        return pair[0]
      }
      // Orca's own word is not one the file accepts; an object fails every check.
      return pairs.some(([own]) => own === value) ? { unusable: value } : value
    }
  }
}

const setting = (name: string, check: ValueCheck, fileWords?: FileWords): PortableSetting => ({
  name,
  check,
  words: fileWords
})

import { DECLARED_SETTINGS_FILE_NAMES } from '../declared-settings'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same keys, each with its name and check.
const DECLARED = Object.fromEntries(
  Object.entries(DECLARED_SETTINGS_FILE_NAMES).map(([key, name]) => [key, setting(name, bool)])
) as Record<keyof typeof DECLARED_SETTINGS_FILE_NAMES, PortableSetting>

/**
 * The settings that live in settings.json. Everything else stays in the profile database.
 *
 * People type and share the file's names, so never change one that has shipped. For a new one:
 * - start with the area's name in keybindings.json, or else its Settings page;
 * - use the words Settings uses, and "workspace" where a plain folder also counts;
 * - make true mean the behavior is on, and end with the unit when a number is unclear without it;
 * - add it to docs/site/content/docs/settings.mdx.
 *
 * A key missing from the file means Orca's default, so do not list a setting that:
 * - names a path, command, environment variable, account, permission or secret (dotfiles are public,
 *   and whoever controls the file must not be able to run code);
 * - starts differently for new and existing profiles (NEW_PROFILE_COHORT_SEEDS). agents.openAs shipped
 *   first, so a new profile writes its Chat start into the file;
 * - Orca itself changes (such as a last-used choice), or that changes a setting not listed here.
 */
const PORTABLE_SETTINGS = {
  // Appearance
  theme: setting('appearance.theme', oneOf('theme')('system', 'dark', 'light')),
  uiLanguage: setting(
    'appearance.language',
    (value) => typeof value === 'string' && normalizeUiLanguage(value) === value
  ),
  appFontFamily: setting('appearance.fontFamily', text),
  reduceVisualEffects: setting('appearance.reduceVisualEffects', bool),
  showTitlebarAppName: setting('appearance.showAppNameInTitleBar', bool),
  showTasksButton: setting('sidebar.showTasks', bool),
  showAutomationsButton: setting('sidebar.showAutomations', bool),
  showArtifactsButton: setting('sidebar.showArtifacts', bool),
  showSkillsButton: setting('sidebar.showSkills', bool),
  showPinnedWorktreesInGroups: setting('sidebar.keepPinnedInLists', bool),
  compactWorktreeCards: setting('sidebar.compactCards', bool),

  // Terminal
  terminalFontSize: setting('terminal.fontSize', range(4, 100)),
  terminalFontFamily: setting('terminal.fontFamily', text),
  terminalFontWeight: setting('terminal.fontWeight', range(1, 1000)),
  terminalFontWeightBold: setting('terminal.boldFontWeight', range(1, 1000)),
  terminalLineHeight: setting('terminal.lineHeight', range(0.5, 5)),
  terminalLigatures: setting('terminal.ligatures', oneOf('terminalLigatures')('auto', 'on', 'off')),
  terminalInlineImages: setting('terminal.inlineImages', bool),
  terminalDroppedImagesPreview: setting('terminal.headerImagePreviews', bool),
  terminalCursorStyle: setting(
    'terminal.cursorStyle',
    oneOf('terminalCursorStyle')('bar', 'block', 'underline')
  ),
  terminalCursorBlink: setting('terminal.cursorBlink', bool),
  terminalCursorOpacity: setting('terminal.cursorOpacity', range(0, 1)),
  terminalThemeDark: setting('terminal.darkTheme', text),
  terminalThemeLight: setting('terminal.lightTheme', text),
  terminalUseSeparateLightTheme: setting('terminal.separateLightTheme', bool),
  terminalDividerColorDark: setting('terminal.darkDividerColor', text),
  terminalDividerColorLight: setting('terminal.lightDividerColor', text),
  terminalAnimateSplits: setting('terminal.animateSplits', bool),
  terminalEqualizeSplits: setting('terminal.equalizeSplits', bool),
  terminalDividerThicknessPx: setting('terminal.dividerThickness', range(0, 100)),
  terminalInactivePaneOpacity: setting('terminal.inactivePaneOpacity', range(0, 1)),
  terminalActivePaneOpacity: setting('terminal.activePaneOpacity', range(0, 1)),
  terminalPaneOpacityTransitionMs: setting('terminal.paneFadeMs', range(0, 10_000)),
  terminalBackgroundOpacity: setting('terminal.backgroundOpacity', range(0, 1)),
  terminalMinimumContrastRatio: setting('terminal.minimumContrastRatio', range(1, 21)),
  terminalPaddingX: setting('terminal.paddingX', range(0, 512)),
  terminalPaddingY: setting('terminal.paddingY', range(0, 512)),
  terminalScrollSensitivity: setting('terminal.scrollSpeed', range(0.01, 100)),
  terminalFastScrollSensitivity: setting('terminal.fastScrollSpeed', range(0.01, 100)),
  terminalTuiScrollSensitivity: setting('terminal.tuiScrollSpeed', range(0.01, 100)),
  terminalScrollbackRows: setting('terminal.scrollbackRows', range(0, 1_000_000)),
  terminalScrollOnUserInput: setting('terminal.scrollToBottomOnInput', bool),
  terminalMouseHideWhileTyping: setting('terminal.hideMouseWhileTyping', bool),
  terminalFocusFollowsMouse: setting('terminal.focusFollowsMouse', bool),
  terminalClipboardOnSelect: setting('terminal.copyOnSelect', bool),
  terminalCopyTrimsGutter: setting('terminal.trimIndentationOnCopy', bool),
  terminalWordSeparator: setting('terminal.wordSeparators', text),
  terminalShortcutPolicy: setting(
    'terminal.shortcutPriority',
    oneOf('terminalShortcutPolicy')('orca-first', 'terminal-first'),
    words(['orca-first', 'orca'], ['terminal-first', 'terminal'])
  ),
  terminalScopeHistoryByWorktree: setting('terminal.shellHistoryPerWorkspace', bool),
  terminalLinkClickBehavior: setting(
    'links.clickAction',
    oneOf('terminalLinkClickBehavior')('actions', 'open', 'none'),
    words(['actions', 'menu'])
  ),
  terminalUrlMiddleClickBehavior: setting(
    'terminal.linkMiddleClickAction',
    oneOf('terminalUrlMiddleClickBehavior')('open', 'actions', 'none'),
    words(['actions', 'menu'])
  ),

  // Editor, diffs and Markdown
  editorFontFamily: setting('editor.fontFamily', text),
  editorFontSize: setting('editor.fontSize', range(4, 100)),
  editorFontWeight: setting('editor.fontWeight', range(1, 1000)),
  editorLineHeight: setting('editor.lineHeight', range(0, 200)),
  editorLigatures: setting('editor.ligatures', oneOf('editorLigatures')('auto', 'on', 'off')),
  codeFontSmoothing: setting(
    'appearance.codeFontSmoothing',
    oneOf('codeFontSmoothing')('grayscale', 'native')
  ),
  editorAutoSave: setting('editor.autoSave', bool),
  editorAutoSaveDelayMs: setting('editor.autoSaveDelayMs', range(0, 3_600_000)),
  editorFormatOnSave: setting('editor.formatOnSave', bool),
  editorInsertFinalNewline: setting('editor.insertFinalNewline', bool),
  editorEndOfLine: setting('editor.endOfLine', oneOf('editorEndOfLine')('auto', 'lf', 'crlf')),
  editorMinimapEnabled: setting('editor.minimap', bool),
  editorInlineBlame: setting('editor.inlineBlame', bool),
  editorHighlightAmbiguousCharacters: setting('editor.highlightAmbiguousCharacters', bool),
  editorWordWrap: setting('editor.wordWrap', bool),
  editorBracketPairColors: setting('editor.bracketPairColors', bool),
  editorBracketPairGuides: setting(
    'editor.bracketPairGuides',
    oneOf('editorBracketPairGuides')('off', 'active', 'all')
  ),
  editorHorizontalBracketGuides: setting(
    'editor.horizontalBracketGuides',
    oneOf('editorHorizontalBracketGuides')('off', 'active', 'all')
  ),
  editorHighlightActiveBracketPair: setting('editor.highlightActiveBracketPair', bool),
  editorIndentGuides: setting('editor.indentGuides', bool),
  editorRulers: setting('editor.rulers', isEditorRulers),
  editorPreviewTabsEnabled: setting('editor.previewTabs', bool),
  richMarkdownSpellcheckEnabled: setting('markdown.spellcheck', bool),
  markdownDefaultViewMode: setting(
    'markdown.defaultView',
    oneOf('markdownDefaultViewMode')('source', 'rich')
  ),
  markdownReviewToolsEnabled: setting('markdown.reviewNotes', bool),
  diffDefaultView: setting('diff.defaultView', oneOf('diffDefaultView')('inline', 'side-by-side')),
  ...DECLARED,

  // Files, source control and tasks
  showGitIgnoredFiles: setting('files.showGitIgnored', bool),
  followSymlinkedDirectories: setting('files.followSymlinks', bool),
  sourceControlViewMode: setting('git.changesView', oneOf('sourceControlViewMode')('list', 'tree')),
  sourceControlGroupOrder: setting(
    'git.changesGroupOrder',
    oneOf('sourceControlGroupOrder')('changes-first', 'staged-first', 'untracked-first')
  ),
  sourceControlCompareAgainstUpstream: setting('git.compareWithUpstream', bool),
  branchPrefix: setting(
    'git.branchPrefix',
    oneOf('branchPrefix')('git-username', 'custom', 'none')
  ),
  branchPrefixCustom: setting('git.customBranchPrefix', text),
  jiraIssueKeyCasing: setting(
    'git.jiraKeyCase',
    oneOf('jiraIssueKeyCasing')('lowercase', 'preserve')
  ),
  autoRenameBranchFromWork: setting('git.autoRenameBranches', bool),
  refreshLocalBaseRefOnWorktreeCreate: setting('git.updateLocalBaseBranch', bool),
  prAutoRefresh: setting(
    'git.prUpdates',
    oneOf('prAutoRefresh')('default', 'off', 'reduced', 'minimal'),
    words(
      ['default', 'automatic'],
      ['reduced', 'less-often'],
      ['minimal', 'rarely'],
      ['off', 'manual']
    )
  ),

  // Tabs, links and confirmations
  ctrlTabOrderMode: setting(
    'tab.switchOrder',
    oneOf('ctrlTabOrderMode')('mru', 'sequential'),
    words(['mru', 'recent'], ['sequential', 'position'])
  ),
  confirmClosePinnedTab: setting('confirm.closePinnedTab', bool),
  tabAutoGenerateTitle: setting('tab.autoName', bool),
  openLinksInApp: setting('links.openInOrca', bool),
  openLinksInAppInBackground: setting('links.openInBackground', bool),
  openLinksInAppModifierInverts: setting('links.invertWithShift', bool),
  skipDeleteWorktreeConfirm: setting('confirm.deleteWorkspace', bool, INVERTED),
  skipDeleteThreadConfirm: setting('confirm.deleteThread', bool, INVERTED),
  skipCloseTerminalWithRunningProcessConfirm: setting('confirm.closeRunningWork', bool, INVERTED),
  skipDeleteAutomationConfirm: setting('confirm.deleteAutomation', bool, INVERTED),
  skipDeleteArtifactConfirm: setting('confirm.deleteArtifact', bool, INVERTED),
  skipDeleteChatConfirm: setting('confirm.deleteChat', bool, INVERTED),

  // Agents and chat
  defaultTuiAgent: setting(
    'agents.defaultAgent',
    (value) =>
      value === null || value === 'blank' || (typeof value === 'string' && isTuiAgent(value)),
    words([null, 'auto'], ['blank', 'none'])
  ),
  agentDefaultSurface: setting('agents.openAs', oneOf('agentDefaultSurface')('chat', 'terminal')),
  nativeChatAutoName: setting('chat.autoName', bool),
  nativeChatScrollToLatestOnSend: setting('chat.scrollToLatestOnSend', bool),
  nativeChatTurnDiffSummary: setting('chat.showChangedFiles', bool),
  nativeChatCiResultLines: setting('chat.showCiResults', bool),
  nativeChatMcpApps: setting('chat.showToolApps', bool),
  nativeChatInlineVisuals: setting('chat.inlineVisuals', bool),
  nativeChatLinkPreviews: setting('links.previews', bool),
  nativeChatLinkBareGitHubReferences: setting('chat.linkIssueNumbers', bool),
  nativeChatOpenedPullRequests: setting('chat.showOpenedPullRequests', bool),
  nativeChatComposerSpellcheck: setting('chat.spellcheck', bool),
  nativeChatPromptHistory: setting('chat.promptHistory', bool),
  nativeChatPromptSuggestions: setting('chat.promptSuggestions', bool),
  nativeChatPromptSuggestionsFallback: setting('chat.promptSuggestionsForOtherAgents', bool)
} as const satisfies { readonly [K in keyof GlobalSettings]?: PortableSetting }

export type PortableSettingKey = keyof typeof PORTABLE_SETTINGS

export function isPortableSettingKey(key: string): key is PortableSettingKey {
  return Object.hasOwn(PORTABLE_SETTINGS, key)
}

export const PORTABLE_SETTING_KEYS: readonly PortableSettingKey[] =
  Object.keys(PORTABLE_SETTINGS).filter(isPortableSettingKey)

export function isValidPortableSetting(key: PortableSettingKey, value: unknown): boolean {
  return PORTABLE_SETTINGS[key].check(value)
}

const KEYS_BY_NAME: ReadonlyMap<string, PortableSettingKey> = new Map(
  PORTABLE_SETTING_KEYS.map((key) => [PORTABLE_SETTINGS[key].name, key])
)

export function portableSettingName(key: PortableSettingKey): string {
  return PORTABLE_SETTINGS[key].name
}

export function portableSettingNamed(name: string): PortableSettingKey | undefined {
  return KEYS_BY_NAME.get(name)
}

export function toSettingsFileValue(key: PortableSettingKey, value: unknown): unknown {
  const { words: fileWords }: PortableSetting = PORTABLE_SETTINGS[key]
  return fileWords ? fileWords.toFile(value) : value
}

/** The result still needs `isValidPortableSetting`. */
export function fromSettingsFileValue(key: PortableSettingKey, value: unknown): unknown {
  const { words: fileWords }: PortableSetting = PORTABLE_SETTINGS[key]
  return fileWords ? fileWords.fromFile(value) : value
}
