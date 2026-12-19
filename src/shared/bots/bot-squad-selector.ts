import {
  assignBotToSquad,
  BOT_SQUAD_MAX_MEMBERS,
  normalizeBotSquads,
  type BotSquad
} from './bot-squads'

export type BotSquadSelectorResult =
  | { ok: true; squad: BotSquad }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'ambiguous'; matches: BotSquad[] }

export type BotSquadAssignmentOutcome =
  | { status: 'assigned'; squad: BotSquad; squads: BotSquad[] }
  | { status: 'squad_not_found' }
  | { status: 'squad_full'; squad: BotSquad }

/** Attempts to assign `botKey` into `squadId`, reporting why if the assignment had to be skipped. */
export function tryAssignBotToSquad(
  squads: readonly BotSquad[],
  botKey: string,
  squadId: string
): BotSquadAssignmentOutcome {
  const target = squads.find((squad) => squad.id === squadId)
  if (!target) {
    return { status: 'squad_not_found' }
  }
  if (!target.memberKeys.includes(botKey) && target.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS) {
    return { status: 'squad_full', squad: target }
  }
  const next = normalizeBotSquads(assignBotToSquad(squads, botKey, target.id))
  const updated = next.find((squad) => squad.id === target.id)
  if (!updated) {
    return { status: 'squad_not_found' }
  }
  return { status: 'assigned', squad: updated, squads: next }
}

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
