import { getKeybindingDefinition } from './definitions'
import {
  getEffectiveKeybindingsForAction,
  isKeybindingAllowedInTerminal,
  isKeybindingPotentialTerminalConflict
} from './effective'
import {
  digitFromInput,
  keybindingMatchesAction,
  keybindingMatchesInput,
  matchKeybindingDigitIndex
} from './matching'
import { getKeybindingConflictIdentity, keybindingConflictIdentityForParsed } from './matching-key'
import { parseKeybinding } from './parser'
import type {
  KeybindingActionId,
  KeybindingMatchOptions,
  KeybindingOverrides,
  PhysicalModifierToken
} from './types'

export type WindowShortcutInput = {
  type?: string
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
  // Carry detector-generated double taps through main’s allowlisted action resolver.
  doubleTapModifier?: PhysicalModifierToken
}

export type WindowShortcutAction =
  | { type: 'zoom'; direction: 'in' | 'out' | 'reset' }
  | { type: 'openSettings' }
  | { type: 'forceReload' }
  | { type: 'toggleWorktreePalette' }
  | { type: 'toggleFloatingTerminal' }
  | { type: 'toggleLeftSidebar' }
  | { type: 'toggleRightSidebar' }
  | { type: 'toggleQuickOpen' }
  | { type: 'toggleQuickCommandsMenu' }
  | { type: 'openNewWorkspace'; startInChat: boolean }
  | { type: 'openWorkspaceBoard' }
  | { type: 'openTasks' }
  | { type: 'toggleAgentDashboard' }
  | { type: 'switchRecentTab' }
  | { type: 'jumpToWorktreeIndex'; index: number }
  | { type: 'jumpToTabIndex'; index: number }
  | { type: 'jumpToBotIndex'; index: number }
  | { type: 'worktreeHistoryNavigate'; direction: 'back' | 'forward' }
  | { type: 'dictationKeyDown' }

const TAB_CYCLE_AND_MOVE_ACTION_IDS = [
  'tab.focusNextPane',
  'tab.focusPreviousPane',
  'tab.nextSameType',
  'tab.previousSameType',
  'tab.nextAllTypes',
  'tab.previousAllTypes',
  'tab.nextTerminal',
  'tab.previousTerminal',
  'tab.moveLeft',
  'tab.moveRight'
] as const

export function matchesRecentTabSwitcherChord(
  input: WindowShortcutInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): boolean {
  const control = Boolean(input.control ?? input.ctrlKey)
  const meta = Boolean(input.meta ?? input.metaKey)
  const alt = Boolean(input.alt ?? input.altKey)
  if (input.code !== 'Tab' || !control || meta || alt) {
    return false
  }
  // Shift reverses the held Ctrl+Tab interaction; gate the family on its unshifted binding.
  const unshifted = { key: input.key, code: input.code, control }
  return (
    keybindingMatchesAction('tab.previousRecent', unshifted, platform, keybindings, options) &&
    (!(input.shift ?? input.shiftKey) ||
      !keybindings ||
      !TAB_CYCLE_AND_MOVE_ACTION_IDS.some(
        (actionId) =>
          Object.hasOwn(keybindings, actionId) &&
          keybindingMatchesAction(actionId, input, platform, keybindings, options)
      ))
  )
}

function isControlKey(input: WindowShortcutInput): boolean {
  return (
    input.code === 'ControlLeft' ||
    input.code === 'ControlRight' ||
    input.code === 'Control' ||
    input.key === 'Control'
  )
}

function isTabKey(input: WindowShortcutInput): boolean {
  return input.code === 'Tab' || input.key === 'Tab'
}

export function isRecentTabSwitcherCommitRelease(input: WindowShortcutInput): boolean {
  if (input.type !== 'keyUp' && input.type !== 'keyup') {
    return false
  }
  if (isControlKey(input)) {
    return true
  }
  const control = input.control ?? input.ctrlKey
  // Some Electron surfaces release Tab after Control is already up; commit rather than strand the switcher.
  return isTabKey(input) && control === false
}

export function nativeZoomCommandMatchesKeybindings(
  direction: 'in' | 'out',
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): boolean {
  const primary =
    platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
  const actionId = direction === 'in' ? 'zoom.in' : 'zoom.out'
  const candidates =
    direction === 'in'
      ? [
          { key: '=', code: 'Equal', shift: false },
          { key: '+', code: 'Equal', shift: true },
          { key: 'Add', code: 'NumpadAdd', shift: false }
        ]
      : [
          { key: '-', code: 'Minus', shift: false },
          { key: 'Subtract', code: 'NumpadSubtract', shift: false }
        ]

  return candidates.some((candidate) =>
    keybindingMatchesAction(
      actionId,
      { ...primary, alt: false, ...candidate },
      platform,
      keybindings,
      options
    )
  )
}

type WindowShortcutResolveOptions = KeybindingMatchOptions & {
  /** Absent = inactive: the chord then resolves to whatever else owns it, or passes through. */
  floatingWorkspaceShortcutsActive?: boolean
}

/** A shifted remap is still New unless the user also bound its unshifted counterpart. */
export function isStartPageChatBinding(
  binding: string,
  bindings: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const parsed = parseKeybinding(binding)
  if (!parsed?.shift || parsed.doubleTapModifier) {
    return false
  }
  const shifted = keybindingConflictIdentityForParsed(parsed, platform)
  if (shifted === getKeybindingConflictIdentity('Mod+Shift+N', platform)) {
    return true
  }
  const base = keybindingConflictIdentityForParsed({ ...parsed, shift: false }, platform)
  return (
    shifted !== base &&
    bindings.some((key) => getKeybindingConflictIdentity(key, platform) === base)
  )
}

export function resolveWindowShortcutAction(
  input: WindowShortcutInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides,
  resolveOptions: WindowShortcutResolveOptions = {}
): WindowShortcutAction | null {
  const { floatingWorkspaceShortcutsActive, ...options } = resolveOptions
  if (keybindingMatchesAction('worktree.history.back', input, platform, keybindings, options)) {
    return {
      type: 'worktreeHistoryNavigate',
      direction: 'back'
    }
  }

  if (keybindingMatchesAction('worktree.history.forward', input, platform, keybindings, options)) {
    return {
      type: 'worktreeHistoryNavigate',
      direction: 'forward'
    }
  }

  if (
    floatingWorkspaceShortcutsActive === true &&
    keybindingMatchesAction('floatingTerminal.toggle', input, platform, keybindings, options)
  ) {
    return { type: 'toggleFloatingTerminal' }
  }

  if (keybindingMatchesAction('zoom.in', input, platform, keybindings, options)) {
    return { type: 'zoom', direction: 'in' }
  }

  if (keybindingMatchesAction('zoom.out', input, platform, keybindings, options)) {
    return { type: 'zoom', direction: 'out' }
  }

  if (keybindingMatchesAction('zoom.reset', input, platform, keybindings, options)) {
    return { type: 'zoom', direction: 'reset' }
  }

  if (keybindingMatchesAction('app.settings', input, platform, keybindings, options)) {
    return { type: 'openSettings' }
  }

  if (keybindingMatchesAction('app.forceReload', input, platform, keybindings, options)) {
    return { type: 'forceReload' }
  }

  if (keybindingMatchesAction('worktree.palette', input, platform, keybindings, options)) {
    return { type: 'toggleWorktreePalette' }
  }

  if (keybindingMatchesAction('sidebar.left.toggle', input, platform, keybindings, options)) {
    return { type: 'toggleLeftSidebar' }
  }

  if (keybindingMatchesAction('sidebar.right.toggle', input, platform, keybindings, options)) {
    return { type: 'toggleRightSidebar' }
  }

  if (keybindingMatchesAction('worktree.quickOpen', input, platform, keybindings, options)) {
    return { type: 'toggleQuickOpen' }
  }

  // Route both New shortcuts through main so editable fields and browser guests behave alike.
  if (keybindingMatchesAction('workspace.create', input, platform, keybindings, options)) {
    const bindings = getEffectiveKeybindingsForAction('workspace.create', platform, keybindings)
    const startInChat = bindings.some(
      (binding) =>
        keybindingMatchesInput(binding, input, platform) &&
        isStartPageChatBinding(binding, bindings, platform)
    )
    return { type: 'openNewWorkspace', startInChat }
  }

  if (keybindingMatchesAction('workspace.openBoard', input, platform, keybindings, options)) {
    return { type: 'openWorkspaceBoard' }
  }

  if (keybindingMatchesAction('voice.dictation', input, platform, keybindings, options)) {
    return { type: 'dictationKeyDown' }
  }

  if (keybindingMatchesAction('view.tasks', input, platform, keybindings, options)) {
    return { type: 'openTasks' }
  }

  if (keybindingMatchesAction('dashboard.toggle', input, platform, keybindings, options)) {
    return { type: 'toggleAgentDashboard' }
  }

  if (keybindingMatchesAction('tab.previousRecent', input, platform, keybindings, options)) {
    return { type: 'switchRecentTab' }
  }

  // Ranges have separate conflict scopes and may share a chord; workspace-first preserves deterministic historical precedence.
  const worktreeIndex = matchKeybindingDigitIndex(
    'workspace.selectByIndex',
    input,
    platform,
    keybindings,
    options
  )
  if (worktreeIndex !== null) {
    return { type: 'jumpToWorktreeIndex', index: worktreeIndex }
  }

  // Bots take the workspace range's old Ctrl+1–9 on Windows/Linux; match after workspaces so macOS stays unchanged.
  const botIndex = matchKeybindingDigitIndex(
    'bot.selectByIndex',
    input,
    platform,
    keybindings,
    options
  )
  if (botIndex !== null) {
    return { type: 'jumpToBotIndex', index: botIndex }
  }

  const tabIndex = matchKeybindingDigitIndex(
    'tab.selectByIndex',
    input,
    platform,
    keybindings,
    options
  )
  if (tabIndex !== null) {
    return { type: 'jumpToTabIndex', index: tabIndex }
  }

  if (keybindingMatchesAction('tab.openQuickCommandsMenu', input, platform, keybindings, options)) {
    return { type: 'toggleQuickCommandsMenu' }
  }

  // Only explicitly allowlisted actions may intercept; leave readline/terminal chords such as Ctrl+R/U/E to the renderer/PTTY.
  return null
}

/** An index jump from a number-row key that types punctuation, so a plugin chord on that punctuation outranks it. */
export function isPunctuationIndexJump(
  action: WindowShortcutAction,
  input: WindowShortcutInput,
  platform: NodeJS.Platform
): boolean {
  return (
    (action.type === 'jumpToWorktreeIndex' ||
      action.type === 'jumpToTabIndex' ||
      action.type === 'jumpToBotIndex') &&
    digitFromInput(input, platform) === null
  )
}

export function getWindowShortcutActionId(action: WindowShortcutAction): KeybindingActionId | null {
  switch (action.type) {
    case 'zoom':
      return action.direction === 'in'
        ? 'zoom.in'
        : action.direction === 'out'
          ? 'zoom.out'
          : 'zoom.reset'
    case 'openSettings':
      return 'app.settings'
    case 'forceReload':
      return 'app.forceReload'
    case 'toggleWorktreePalette':
      return 'worktree.palette'
    case 'toggleFloatingTerminal':
      return 'floatingTerminal.toggle'
    case 'toggleLeftSidebar':
      return 'sidebar.left.toggle'
    case 'toggleRightSidebar':
      return 'sidebar.right.toggle'
    case 'toggleQuickOpen':
      return 'worktree.quickOpen'
    case 'toggleQuickCommandsMenu':
      return 'tab.openQuickCommandsMenu'
    case 'openNewWorkspace':
      return 'workspace.create'
    case 'openWorkspaceBoard':
      return 'workspace.openBoard'
    case 'openTasks':
      return 'view.tasks'
    case 'toggleAgentDashboard':
      return 'dashboard.toggle'
    case 'switchRecentTab':
      return 'tab.previousRecent'
    case 'worktreeHistoryNavigate':
      return action.direction === 'back' ? 'worktree.history.back' : 'worktree.history.forward'
    case 'dictationKeyDown':
      return 'voice.dictation'
    case 'jumpToWorktreeIndex':
      return 'workspace.selectByIndex'
    case 'jumpToTabIndex':
      return 'tab.selectByIndex'
    case 'jumpToBotIndex':
      return 'bot.selectByIndex'
  }
}

export function windowShortcutActionCapturesTerminal(action: WindowShortcutAction): boolean {
  const actionId = getWindowShortcutActionId(action)
  if (!actionId) {
    return false
  }
  const definition = getKeybindingDefinition(actionId)
  if (!definition || isKeybindingAllowedInTerminal(definition)) {
    return false
  }
  return isKeybindingPotentialTerminalConflict(definition)
}
