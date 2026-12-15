import type { KeybindingActionId, ModifierToken } from './types'
import { formatMetaKey } from './formatting'
import {
  keybindingConflictIdentities,
  keybindingConflictIdentityForParsed,
  platformModifiers,
  resolveModifierToken
} from './matching-key'
import {
  modifierTokensWithNamePrefix,
  normalizeKeyToken,
  parseKeybinding,
  parseModifierToken
} from './parser'

type HeldModifier = ReturnType<typeof resolveModifierToken>

// Labels name the Meta key Win or Super off macOS; the parser knows it as meta.
function spellMetaKeyForParser(query: string, platform: NodeJS.Platform): string {
  const metaName = formatMetaKey(platform).toLowerCase()
  return query
    .split('+')
    .map((word) => (word.trim().toLowerCase() === metaName ? 'meta' : word))
    .join('+')
}

function modifiersNamedWithPrefix(prefix: string, platform: NodeJS.Platform): ModifierToken[] {
  const exact = parseModifierToken(prefix)
  if (exact) {
    return [exact]
  }
  const tokens = modifierTokensWithNamePrefix(prefix)
  return formatMetaKey(platform).toLowerCase().startsWith(prefix.toLowerCase())
    ? [...tokens, 'Cmd']
    : tokens
}

/**
 * Whether a typed key query names one of an action's bindings: a whole chord (`shift+cmd+r`)
 * by conflict identity, otherwise its modifier names (`shift`, `cmd+sh`) in any order.
 */
export function keybindingsMatchSearchQuery(
  actionId: KeybindingActionId,
  bindings: readonly string[],
  rawQuery: string,
  platform: NodeJS.Platform
): boolean {
  const query = spellMetaKeyForParser(rawQuery, platform)
  const chord = parseKeybinding(query)
  if (chord) {
    const identity = keybindingConflictIdentityForParsed(chord, platform)
    return bindings.some((binding) =>
      keybindingConflictIdentities(actionId, binding, platform).includes(identity)
    )
  }
  const words = query.split('+').map((word) => word.trim())
  // Only the last segment of a chord can be half typed; a lone word must name a modifier.
  const typing = words.length > 1 ? (words.pop() ?? '') : ''
  const required = new Set<HeldModifier>()
  let key: string | null = null
  for (const word of words.filter(Boolean)) {
    const modifier = parseModifierToken(word)
    if (modifier) {
      required.add(resolveModifierToken(modifier, platform))
      continue
    }
    const token = normalizeKeyToken(word)
    if (!token || key) {
      return false
    }
    key = token
  }
  if (required.size === 0 && !key && !typing) {
    return false
  }
  const typedModifiers = typing
    ? modifiersNamedWithPrefix(typing, platform).map((token) =>
        resolveModifierToken(token, platform)
      )
    : []
  return bindings.some((binding) => {
    const parsed = parseKeybinding(binding)
    if (!parsed || (key && parsed.key !== key)) {
      return false
    }
    const held = platformModifiers(parsed, platform)
    if (![...required].every((modifier) => held[modifier])) {
      return false
    }
    return (
      !typing ||
      typedModifiers.some((modifier) => held[modifier]) ||
      (!key && parsed.key.toLowerCase().startsWith(typing.toLowerCase()))
    )
  })
}
