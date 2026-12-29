import type { UIZoomDirection } from '../app-lifecycle/windows/ui-zoom-level'
import { keybindingMatchesAction } from './matching'
import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from './types'

const ZOOM_SHORTCUTS: readonly [KeybindingActionId, UIZoomDirection][] = [
  ['zoom.in', 'in'],
  ['zoom.out', 'out'],
  ['zoom.reset', 'reset']
]

export function resolveZoomShortcutDirection(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides,
  options: KeybindingMatchOptions = { context: 'app' }
): UIZoomDirection | null {
  for (const [actionId, direction] of ZOOM_SHORTCUTS) {
    if (keybindingMatchesAction(actionId, input, platform, keybindings, options)) {
      return direction
    }
  }
  return null
}
