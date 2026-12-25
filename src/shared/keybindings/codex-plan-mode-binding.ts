import type { KeybindingActionId } from './types'
import { getKeybindingConflictIdentity } from './matching-key'
import { isDoubleTapBinding } from './normalization'
import { KEYBINDING_REASON_COPY } from './keybinding-diagnostic-copy'

const CODEX_PLAN_MODE = 'chat.toggleCodexPlanMode'

export function isCodexPlanModePasteBinding(
  actionId: KeybindingActionId,
  binding: string,
  platform: NodeJS.Platform
): boolean {
  return (
    actionId === CODEX_PLAN_MODE &&
    platform === 'darwin' &&
    getKeybindingConflictIdentity(binding, platform) ===
      getKeybindingConflictIdentity('Mod+V', platform)
  )
}

export function findUnsupportedCodexPlanModeBinding(
  actionId: KeybindingActionId,
  bindings: readonly string[],
  platform: NodeJS.Platform,
  unchangedBindings: readonly string[] = []
): { binding: string; reason: 'paste' | 'doubleTap' } | undefined {
  if (actionId !== CODEX_PLAN_MODE) {
    return undefined
  }
  for (const binding of bindings) {
    if (unchangedBindings.includes(binding)) {
      continue
    }
    if (isCodexPlanModePasteBinding(actionId, binding, platform)) {
      return { binding, reason: 'paste' }
    }
    if (isDoubleTapBinding(binding)) {
      return { binding, reason: 'doubleTap' }
    }
  }
  return undefined
}

export function assertCodexPlanModeBindingEdit(
  actionId: KeybindingActionId,
  bindings: readonly string[],
  platform: NodeJS.Platform,
  unchangedBindings: readonly string[]
): void {
  const issue = findUnsupportedCodexPlanModeBinding(actionId, bindings, platform, unchangedBindings)
  if (issue) {
    throw new Error(
      issue.reason === 'paste'
        ? 'Command+V is reserved for Paste on macOS.'
        : KEYBINDING_REASON_COPY.doubleTapUnsupported
    )
  }
}
