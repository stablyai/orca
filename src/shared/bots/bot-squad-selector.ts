import type { BotSquad } from './bot-squads'

export type BotSquadSelectorResult =
  | { ok: true; squad: BotSquad }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'ambiguous'; matches: BotSquad[] }

/**
 * Resolves a squad selector by exact ID first, then unambiguous case-insensitive name.
 * Rejects duplicate case-insensitive names instead of silently picking the first match.
 */
export function resolveBotSquadSelector(
  squads: readonly BotSquad[],
  selector: string
): BotSquadSelectorResult {
  const trimmed = selector.trim()
  if (!trimmed) {
    return { ok: false, reason: 'not_found' }
  }
  const byId = squads.find((squad) => squad.id === trimmed)
  if (byId) {
    return { ok: true, squad: byId }
  }
  const key = trimmed.toLowerCase()
  const byName = squads.filter((squad) => squad.name.toLowerCase() === key)
  if (byName.length === 1) {
    return { ok: true, squad: byName[0] }
  }
  if (byName.length > 1) {
    return { ok: false, reason: 'ambiguous', matches: byName }
  }
  return { ok: false, reason: 'not_found' }
}

export function formatBotSquadSelectorError(
  selector: string,
  result: Exclude<BotSquadSelectorResult, { ok: true }>
): string {
  if (result.reason === 'ambiguous') {
    const ids = result.matches.map((squad) => squad.id).join(', ')
    return `Multiple squads match "${selector}" (${ids}). Specify the squad ID instead.`
  }
  return `No squad named ${selector}`
}
