import type { KeybindingReasonCode } from './keybinding-diagnostic-copy'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'

export type KeybindingScope =
  | 'global'
  | 'tabs'
  | 'terminal'
  | 'browser'
  | 'editor'
  | 'fileExplorer'
  | 'composer'
  | 'chat'
  | 'settings'
  | 'botItem'

export type KeybindingContext = 'app' | 'terminal' | 'browser'

export type KeybindingPlatform = 'darwin' | 'linux' | 'win32'

export type TerminalShortcutPolicy = 'orca-first' | 'terminal-first'

export type KeybindingMatchOptions = {
  context?: KeybindingContext
  terminalShortcutPolicy?: TerminalShortcutPolicy
}

export type AgentTabActionId = `tab.newAgent.${TuiAgent}`
export type PluginKeybindingActionId = `plugin:${string}`

export type KeybindingActionId =
  | 'worktree.quickOpen'
  | 'worktree.palette'
  | 'worktree.navigateUp'
  | 'worktree.navigateDown'
  | 'app.settings'
  | 'app.forceReload'
  | 'workspace.create'
  | 'workspace.rename'
  | 'workspace.delete'
  | 'workspace.openBoard'
  | 'workspace.selectByIndex'
  | 'voice.dictation'
  | 'view.tasks'
  | 'view.plugins'
  | 'dashboard.toggle'
  | 'sidebar.left.toggle'
  | 'sidebar.right.toggle'
  | 'sidebar.explorer.toggle'
  | 'sidebar.search.toggle'
  | 'sidebar.sourceControl.toggle'
  | 'sidebar.checks.toggle'
  | 'sidebar.ports.toggle'
  | 'sidebar.sleepingWorkspaces.toggle'
  | 'sidebar.childWorkspaces.toggle'
  | 'sidebar.projects.toggleCollapse'
  | 'sidebar.focusWorktreeList'
  | 'floatingTerminal.toggle'
  | 'floatingWorkspace.maximize'
  | 'floatingWorkspace.minimize'
  | 'zoom.in'
  | 'zoom.out'
  | 'zoom.reset'
  | 'worktree.history.back'
  | 'worktree.history.forward'
  | 'tab.newTerminal'
  | 'tab.newAgent'
  | AgentTabActionId
  | 'tab.newBrowser'
  | 'tab.newBrowserSplitRight'
  | 'tab.newSimulator'
  | 'tab.newMarkdown'
  | 'tab.openMarkdown'
  | 'tab.close'
  | 'tab.closeAll'
  | 'tab.rename'
  | 'tab.reopenClosed'
  | 'tab.moveLeft'
  | 'tab.moveRight'
  | 'tab.nextSameType'
  | 'tab.previousSameType'
  | 'tab.nextAllTypes'
  | 'tab.previousAllTypes'
  | 'tab.previousRecent'
  | 'tab.nextTerminal'
  | 'tab.previousTerminal'
  | 'tab.selectByIndex'
  | 'tab.openQuickCommandsMenu'
  | 'browser.find'
  | 'chat.find'
  | 'chat.togglePlanMode'
  | 'chat.increaseEffort'
  | 'chat.decreaseEffort'
  | 'browser.back'
  | 'browser.forward'
  | 'browser.reload'
  | 'browser.hardReload'
  | 'browser.focusAddressBar'
  | 'browser.showHistory'
  | 'browser.grabElement'
  | 'browser.annotateElement'
  | 'editor.find'
  | 'editor.replace'
  | 'editor.save'
  | 'editor.markdownPreview'
  | 'editor.toggleWordWrap'
  | 'editor.toggleChangesView'
  | 'editor.copyContext'
  | 'editor.previousChange'
  | 'editor.nextChange'
  | 'editor.navigateBack'
  | 'editor.navigateForward'
  | 'editor.goToSymbolInWorkspace'
  | 'editor.addReviewNote'
  | 'sourceControl.sendReviewNotes'
  | 'fileExplorer.undo'
  | 'fileExplorer.redo'
  | 'fileExplorer.copyPath'
  | 'fileExplorer.copyRelativePath'
  | 'fileExplorer.delete'
  | 'fileExplorer.toggleDotfiles'
  | 'settings.search'
  | 'page.search'
  | 'terminal.copySelection'
  | 'terminal.selectAll'
  | 'terminal.paste'
  | 'terminal.search'
  | 'terminal.clear'
  | 'terminal.focusNextPane'
  | 'terminal.focusPreviousPane'
  | 'terminal.equalizePaneSizes'
  | 'terminal.expandPane'
  | 'terminal.setTitle'
  | 'terminal.clearPaneTitle'
  | 'terminal.copySessionId'
  | 'terminal.closePane'
  | 'terminal.splitRight'
  | 'terminal.splitDown'
  | 'terminal.switchInputSource'
  | 'terminal.toggleNativeChat'
  | 'botItem.back'
  | 'botItem.previous'
  | 'botItem.next'
  | PluginKeybindingActionId

export type KeybindingOverrides = Partial<Record<KeybindingActionId, string[]>>

export type KeybindingFileDiagnostic = {
  severity: 'warning' | 'error'
  message: string
  actionId?: string
  section?: string
  /** Semantic id of `message`; renderers translate by it and fall back to `message`. */
  code?: string
  params?: Record<string, string | number>
  /** Code of params.reason when that reason is an Orca sentence, not verbatim text. */
  reasonCode?: string
  /** Actions named by a conflict diagnostic, so renderers can show localized titles. */
  actionIds?: string[]
}

export type KeybindingFileSnapshot = {
  path: string
  platform: KeybindingPlatform
  exists: boolean
  overrides: KeybindingOverrides
  defaultOverrides?: KeybindingOverrides
  commonOverrides: KeybindingOverrides
  platformOverrides: Partial<Record<KeybindingPlatform, KeybindingOverrides>>
  diagnostics: KeybindingFileDiagnostic[]
  /** Published with `overrides` so readers never pair this predicate with another map; absent = inactive. */
  floatingWorkspaceShortcutsActive?: boolean
  /** Increases with every publish from one source; readers drop a snapshot older than one they applied. */
  generation?: number
}

export type PlatformBindings = {
  darwin: readonly string[]
  linux: readonly string[]
  win32: readonly string[]
}

export type KeybindingDefinition = {
  id: KeybindingActionId
  title: string
  group: string
  scope: KeybindingScope
  searchKeywords: readonly string[]
  defaultBindings: PlatformBindings
  // 'non-default-chords': under Terminal first, only chords the user chose run.
  allowInTerminal?: boolean | 'non-default-chords'
  // Leaving it out means a focused text field keeps every key.
  allowInTextField?: 'non-default-chords'
  // The chat prompt mirrors the terminal, so it yields even the default chords.
  runsInChatPrompt?: boolean
  allowBareKeybindings?: boolean
  allowShiftOnlyKeybindings?: boolean
  // For handlers that read raw key events, which never carry a detected double-tap.
  rejectDoubleTapKeybindings?: boolean
  // For handlers that run after the chat box's own Escape, which stops the agent.
  rejectEscapeKeybindings?: boolean
  conflictGroup?: string
  conflictGroups?: readonly KeybindingScope[]
  implicitDefaultYields?: boolean
}

export type ModifierToken = 'Mod' | 'Cmd' | 'Ctrl' | 'Alt' | 'Shift'
export type PhysicalModifierToken = Exclude<ModifierToken, 'Mod'>

export type KeybindingInput = {
  key?: string
  code?: string
  alt?: boolean
  meta?: boolean
  control?: boolean
  shift?: boolean
  altKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  altGraph?: boolean
  getModifierState?: (key: 'AltGraph') => boolean
  // IME ownership; React events nest it in nativeEvent. Composing keydowns never match by physical key.
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
  // Set only by the double-tap detector; always a physical token (never 'Mod').
  doubleTapModifier?: PhysicalModifierToken
}

export type ParsedKeybinding = {
  mod: boolean
  meta: boolean
  control: boolean
  alt: boolean
  shift: boolean
  key: string
  doubleTapModifier?: ModifierToken
}

export type NormalizeKeybindingOptions = {
  allowBareKeybindings?: boolean
  allowShiftOnlyKeybindings?: boolean
  rejectDoubleTapKeybindings?: boolean
  rejectEscapeKeybindings?: boolean
}

export type KeybindingValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string; errorCode?: KeybindingReasonCode }

export type KeybindingConflict = {
  binding: string
  actionIds: KeybindingActionId[]
}

export type FindKeybindingConflictOptions = {
  ignoredActionIds?: Iterable<KeybindingActionId>
  relevantActionIds?: Iterable<KeybindingActionId>
  /** Include native interception for Settings writes, diagnostics and inherited defaults; saved overrides use scope-only checks. */
  includeMainProcessInterception?: boolean
  /** Settings and save checks only; the inherited-defaults resolver must not drop tab chords for it. */
  includeWorkspaceCapture?: boolean
}
