import { hasModifier } from './parser'
import {
  isLatinShortcutKey,
  isPrimaryEditingLetter,
  isTextEditingKey
} from './input-key-identities'
import { keybindingRunsInChatPrompt, keybindingRunsInTextField } from './matching'
import type { KeybindingActionId, KeybindingInput } from './types'

export type TextShortcutInput = KeybindingInput

export function textInputOwnsComposition(input: TextShortcutInput): boolean {
  return Boolean(
    input.isComposing ||
    input.key === 'Process' ||
    input.key === 'Dead' ||
    input.altGraph ||
    input.getModifierState?.('AltGraph')
  )
}

/** An Option (Mac) or Alt chord that types a character in a text field. */
export function shortcutProducesText(input: TextShortcutInput, platform: NodeJS.Platform): boolean {
  const alt = hasModifier(input, 'alt')
  const meta = hasModifier(input, 'meta')
  const control = hasModifier(input, 'control')
  const key = input.key?.toLowerCase()
  const physicalLetter = input.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase()
  // Electron has no AltGraph flag; a produced character differing from its physical key is text.
  return Boolean(
    (platform === 'darwin' && alt && !meta && !control && input.key?.length === 1) ||
    (platform !== 'darwin' &&
      alt &&
      !meta &&
      key?.length === 1 &&
      physicalLetter &&
      key !== physicalLetter)
  )
}

/** The prompt owns editing and submit keys; unrelated app commands remain available. */
export function nativeChatPromptClaimsShortcut(
  input: TextShortcutInput,
  platform: NodeJS.Platform,
  actionId?: KeybindingActionId,
  // A chat pane's composer, as opposed to the same editor reused elsewhere (item comments).
  inChatPane = false
): boolean {
  if (textInputOwnsComposition(input)) {
    return true
  }
  const alt = hasModifier(input, 'alt')
  const meta = hasModifier(input, 'meta')
  const control = hasModifier(input, 'control')
  const key = input.key?.toLowerCase()
  const physicalLetter = input.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase()
  const editingLetter = key && isLatinShortcutKey(key) ? key : (physicalLetter ?? key)
  if (shortcutProducesText(input, platform)) {
    return true
  }
  if (input.doubleTapModifier) {
    return false
  }
  if (key && ['enter', 'escape', 'tab'].includes(key)) {
    return true
  }
  if (
    actionId &&
    (inChatPane
      ? keybindingRunsInChatPrompt(actionId, input, platform)
      : keybindingRunsInTextField(actionId, input, platform))
  ) {
    return false
  }
  if (isTextEditingKey(key)) {
    return true
  }
  if (!alt && !meta && !control && key?.length === 1) {
    return true
  }
  const primary = platform === 'darwin' ? meta : control
  if (primary && !alt && isPrimaryEditingLetter(editingLetter, hasModifier(input, 'shift'))) {
    return true
  }
  if (primary && alt && (key === '0' || input.code === 'Digit0')) {
    return true
  }
  if (platform !== 'darwin') {
    return key === 'insert'
  }
  return Boolean(
    control && !meta && !alt && editingLetter && 'abdefhknoptvy'.includes(editingLetter)
  )
}
