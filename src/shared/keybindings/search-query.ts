import type { KeybindingActionId, ModifierToken } from './types'
import { formatMetaKey } from './formatting'
import {
  keybindingConflictIdentities,
  keybindingConflictIdentityForParsed,
  platformModifiers,
  resolveModifierToken
} from './matching-key'
import {
  MODIFIER_TOKEN_NAMES,
  normalizeKeyToken,
  parseKeybinding,
  parseModifierToken
} from './parser'

type HeldModifier = ReturnType<typeof resolveModifierToken>

// Labels name the Meta key Win or Super off macOS and double taps "Double-tap"; the parser knows meta and doubletap.
function spellQueryForParser(query: string, platform: NodeJS.Platform): string {
  const metaName = formatMetaKey(platform).toLowerCase()
  return query
    .split('+')
    .map((word) => {
      const lower = word.trim().toLowerCase()
      if (lower === metaName) {
        return 'meta'
      }
      return lower === 'double-tap' ? 'doubletap' : word
    })
    .join('+')
}

// A half-typed last segment could still become `doubletap` or `double-tap` (`cmd+do`).
function couldBecomeDoubleTap(prefix: string): boolean {
  const lower = prefix.toLowerCase()
  return lower !== '' && ('doubletap'.startsWith(lower) || 'double-tap'.startsWith(lower))
}

export function isModifierSearchName(query: string, platform: NodeJS.Platform): boolean {
  return parseModifierToken(spellQueryForParser(query, platform)) !== null
}

// Modifiers a half-typed word could still become (`sh` → Shift), Win/Super included.
function modifiersWithNamePrefix(prefix: string, platform: NodeJS.Platform): ModifierToken[] {
  if (!prefix) {
    return []
  }
  const lower = prefix.toLowerCase()
  const tokens = new Set<ModifierToken>()
  for (const [name, token] of MODIFIER_TOKEN_NAMES) {
    if (name.startsWith(lower)) {
      tokens.add(token)
    }
  }
  if (formatMetaKey(platform).toLowerCase().startsWith(lower)) {
    tokens.add('Cmd')
  }
  return [...tokens]
}

/**
 * Finds the actions whose bindings a typed key query names: a whole chord (`shift+cmd+r`)
 * by conflict identity, otherwise its modifier names (`shift`, `cmd+sh`) in any order.
 */
export function buildKeybindingSearchMatcher(
  rawQuery: string,
  platform: NodeJS.Platform
): (actionId: KeybindingActionId, bindings: readonly string[]) => boolean {
  const query = spellQueryForParser(rawQuery, platform)
  const chord = parseKeybinding(query)
  if (chord) {
    const identity = keybindingConflictIdentityForParsed(chord, platform)
    return (actionId, bindings) =>
      bindings.some((binding) =>
        keybindingConflictIdentities(actionId, binding, platform).includes(identity)
      )
  }
  const words = query.split('+').map((word) => word.trim())
  // Only the last segment of a chord can be half typed; a lone word must name a modifier or doubletap.
  const typing = words.length > 1 ? (words.pop() ?? '') : ''
  const required = new Set<HeldModifier>()
  let key: string | null = null
  let doubleTap = false
  for (const word of words.filter(Boolean)) {
    if (word.toLowerCase() === 'doubletap') {
      if (doubleTap) {
        return () => false
      }
      doubleTap = true
      continue
    }
    const modifier = parseModifierToken(word)
    if (modifier) {
      required.add(resolveModifierToken(modifier, platform))
      continue
    }
    const token = normalizeKeyToken(word)
    if (!token || key || doubleTap) {
      return () => false
    }
    key = token
  }
  if (required.size === 0 && !key && !typing && !doubleTap) {
    return () => false
  }
  const typedModifier = parseModifierToken(typing)
  const typedDoubleTap = !typedModifier && !doubleTap && couldBecomeDoubleTap(typing)
  const typedModifiers = typedModifier
    ? [resolveModifierToken(typedModifier, platform)]
    : modifiersWithNamePrefix(typing, platform)
        .map((token) => resolveModifierToken(token, platform))
        // A guess already typed (`cmd+com` → Command) would match every row; let the key name narrow.
        .filter((modifier) => !required.has(modifier))
  return (_actionId, bindings) =>
    bindings.some((binding) => {
      const parsed = parseKeybinding(binding)
      if (!parsed || (key && parsed.key !== key) || (doubleTap && !parsed.doubleTapModifier)) {
        return false
      }
      const held = platformModifiers(parsed, platform)
      if (![...required].every((modifier) => held[modifier])) {
        return false
      }
      return (
        !typing ||
        typedModifiers.some((modifier) => held[modifier]) ||
        (typedDoubleTap && parsed.doubleTapModifier !== undefined) ||
        (!key && !doubleTap && parsed.key.toLowerCase().startsWith(typing.toLowerCase()))
      )
    })
}
