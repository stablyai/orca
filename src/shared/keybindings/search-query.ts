import type { KeybindingActionId, ModifierToken } from './types'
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
  parseKeybindingSequence,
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

/**
 * Finds the actions whose bindings a typed key query names: a whole chord (`shift+cmd+r`)
 * by conflict identity, otherwise its modifier names (`shift`, `cmd+sh`) in any order.
 */
export function buildKeybindingSearchMatcher(
  rawQuery: string,
  platform: NodeJS.Platform
): (actionId: KeybindingActionId, bindings: readonly string[]) => boolean {
  const query = spellQueryForParser(rawQuery, platform)
  const sequenceQuery = parseKeybindingSequence(query)
  if (sequenceQuery && sequenceQuery.length > 1) {
    const queryIdentities = sequenceQuery.map((chord) =>
      keybindingConflictIdentityForParsed(chord, platform)
    )
    const queryPrefix = queryIdentities.join(' ')
    return (_actionId, bindings) =>
      bindings.some((binding) => {
        const parsed = parseKeybindingSequence(binding)
        if (!parsed || parsed.length < sequenceQuery.length) {
          return false
        }
        const candidatePrefix = parsed
          .slice(0, sequenceQuery.length)
          .map((chord) => keybindingConflictIdentityForParsed(chord, platform))
          .join(' ')
        return candidatePrefix === queryPrefix
      })
  }
  const chord = parseKeybinding(query)
  if (chord) {
    // A key name alone (ArrowLeft) should find the same modified shortcuts as its glyph (←).
    if (!query.includes('+')) {
      return (_actionId, bindings) =>
        bindings.some((binding) =>
          (parseKeybindingSequence(binding) ?? []).some((step) => step.key === chord.key)
        )
    }
    const identity = keybindingConflictIdentityForParsed(chord, platform)
    return (actionId, bindings) =>
      bindings.some(
        (binding) =>
          keybindingConflictIdentities(actionId, binding, platform).includes(identity) ||
          (parseKeybindingSequence(binding) ?? []).some(
            (step) => keybindingConflictIdentityForParsed(step, platform) === identity
          )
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
  return (_actionId, bindings) =>
    bindings.some((binding) => {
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
        (typingDoubleTap && Boolean(parsed.doubleTapModifier)) ||
        (!key && parsed.key.toLowerCase().startsWith(typing))
      )
    })
}
