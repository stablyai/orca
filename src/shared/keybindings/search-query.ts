import type { KeybindingActionId, ModifierToken } from './types'
import { DIGIT_INDEX_KEY_PATTERN, isDigitIndexActionId } from './definitions-support'
import { formatMetaKey } from './formatting'
import {
  keybindingConflictIdentities,
  keybindingConflictIdentityForParsed,
  platformModifiers,
  resolveModifierToken
} from './matching-key'
import { isDoubleTapBinding } from './normalization'
import {
  MODIFIER_TOKEN_NAMES,
  normalizeKeyToken,
  parseKeybinding,
  parseModifierToken
} from './parser'

type HeldModifier = ReturnType<typeof resolveModifierToken>

// Labels name the Meta key Win or Super off macOS and say "Double-tap"; the parser knows meta and doubletap.
function spellQueryForParser(query: string, platform: NodeJS.Platform): string {
  const metaName = formatMetaKey(platform).toLowerCase()
  return query
    .split('+')
    .map((word) => {
      const name = word.trim().toLowerCase()
      if (name === metaName) {
        return 'meta'
      }
      return name === 'double-tap' ? 'doubletap' : word
    })
    .join('+')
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

function matchesSearchKey(actionId: KeybindingActionId, bindingKey: string, queryKey: string) {
  return (
    bindingKey === queryKey ||
    (isDigitIndexActionId(actionId) &&
      DIGIT_INDEX_KEY_PATTERN.test(bindingKey) &&
      DIGIT_INDEX_KEY_PATTERN.test(queryKey))
  )
}

/** True for a modifier plus a key (`ctrl+a`), which only conflict identity should match; not `+` or `+a`. */
export function isWholeChordSearch(rawQuery: string, platform: NodeJS.Platform): boolean {
  const chord = parseKeybinding(spellQueryForParser(rawQuery, platform))
  return chord !== null && (chord.mod || chord.meta || chord.control || chord.alt || chord.shift)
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
    // A key name alone (ArrowLeft) should find the same modified shortcuts as its glyph (←).
    if (!query.includes('+')) {
      return (actionId, bindings) =>
        bindings.some((binding) => {
          const parsed = parseKeybinding(binding)
          return parsed !== null && matchesSearchKey(actionId, parsed.key, chord.key)
        })
    }
    const identity = keybindingConflictIdentityForParsed(chord, platform)
    return (actionId, bindings) =>
      bindings.some((binding) =>
        keybindingConflictIdentities(actionId, binding, platform).includes(identity)
      )
  }
  if (query.trim().toLowerCase() === 'doubletap') {
    return (_actionId, bindings) => bindings.some(isDoubleTapBinding)
  }
  const words = query.split('+').map((word) => word.trim())
  // Only the last segment of a chord can be half typed; a lone word must name a modifier.
  const typing = words.length > 1 ? (words.pop() ?? '').toLowerCase() : ''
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
      return () => false
    }
    key = token
  }
  if (required.size === 0 && !key && !typing) {
    return () => false
  }
  const typingDoubleTap =
    words.length === 1 &&
    required.size === 1 &&
    ('doubletap'.startsWith(typing) || 'double-tap'.startsWith(typing))
  const typedModifier = parseModifierToken(typing)
  const typedModifiers = typedModifier
    ? [resolveModifierToken(typedModifier, platform)]
    : modifiersWithNamePrefix(typing, platform)
        .map((token) => resolveModifierToken(token, platform))
        // A guess already typed (`cmd+com` → Command) would match every row; let the key name narrow.
        .filter((modifier) => !required.has(modifier))
  return (actionId, bindings) =>
    bindings.some((binding) => {
      const parsed = parseKeybinding(binding)
      if (!parsed || (key && !matchesSearchKey(actionId, parsed.key, key))) {
        return false
      }
      const held = platformModifiers(parsed, platform)
      if (![...required].every((modifier) => held[modifier])) {
        return false
      }
      return (
        !typing ||
        typedModifiers.some((modifier) => held[modifier]) ||
        (typingDoubleTap && Boolean(parsed.doubleTapModifier)) ||
        (!key && parsed.key.toLowerCase().startsWith(typing))
      )
    })
}
