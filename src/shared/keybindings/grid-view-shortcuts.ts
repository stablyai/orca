import { keybindingMatchesAction, matchKeybindingDigitIndex } from './matching'
import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from './types'

/** What the desktop grid view shows: the grid itself, one of its cells alone, or nothing (no grid). */
export type GridViewScreen = 'none' | 'focus' | 'grid'

export type GridViewDirection = 'left' | 'right' | 'up' | 'down'

const DIRECTION_ACTIONS: readonly (readonly [GridViewDirection, KeybindingActionId])[] = [
  ['left', 'gridView.activateLeft'],
  ['right', 'gridView.activateRight'],
  ['up', 'gridView.activateUp'],
  ['down', 'gridView.activateDown']
]

export type GridViewShortcut =
  | { type: 'activateCell'; cellNumber: number }
  | { type: 'toggleFocus' }
  | { type: 'move'; direction: GridViewDirection }
  | { type: 'close' }
  | { type: 'toggleLater' }

/** The grid chord this key is on the given screen; the arrows only while the grid itself shows. */
export function matchGridViewShortcut(
  screen: GridViewScreen,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): GridViewShortcut | null {
  if (screen === 'none') {
    return null
  }
  const index = matchKeybindingDigitIndex(
    'gridView.focusCellByIndex',
    input,
    platform,
    keybindings,
    options
  )
  if (index !== null) {
    return { type: 'activateCell', cellNumber: index + 1 }
  }
  if (keybindingMatchesAction('gridView.toggleFocus', input, platform, keybindings, options)) {
    return { type: 'toggleFocus' }
  }
  if (keybindingMatchesAction('gridView.close', input, platform, keybindings, options)) {
    return { type: 'close' }
  }
  if (keybindingMatchesAction('gridView.toggleLater', input, platform, keybindings, options)) {
    return { type: 'toggleLater' }
  }
  if (screen !== 'grid') {
    return null
  }
  for (const [direction, actionId] of DIRECTION_ACTIONS) {
    if (keybindingMatchesAction(actionId, input, platform, keybindings, options)) {
      return { type: 'move', direction }
    }
  }
  return null
}
