import type { KeybindingDefinition } from './types'
import { platformBindings } from './definitions-support'

export const KEYBINDING_DEFINITION_EDITOR_NAVIGATION: readonly KeybindingDefinition[] = [
  {
    id: 'editor.goBack',
    title: 'Editor: Go Back',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'history', 'navigation', 'back', 'previous'],
    // Monaco owns primary-modifier arrows; worktree history owns Mod+Alt+ArrowLeft; Mod+Minus zooms out.
    defaultBindings: platformBindings(['Mod+Alt+Minus'])
  },
  {
    id: 'editor.goForward',
    title: 'Editor: Go Forward',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'history', 'navigation', 'forward', 'next'],
    defaultBindings: platformBindings(['Mod+Alt+Shift+Minus'])
  }
]
