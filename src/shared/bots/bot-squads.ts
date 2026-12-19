// First-class Squads in the Bots sidebar: pure model, normalization, and mutations.
// A Squad is an organizational team container (distinct from BotGroup, which is a shared chat room).
export const BOT_SQUAD_NAME_MAX_LENGTH = 64
export const BOT_SQUAD_MAX_COUNT = 200
export const BOT_SQUAD_MAX_MEMBERS = 200
export const BOT_SQUAD_ENTRY_PREFIX = 'squad:'

export type BotSquadFold = 'open' | 'folded'

export type BotSquad = {
  id: string
  name: string
  /** Host-qualified bot entry keys (`${hostId}/${botId}`) belonging to this squad, in manual order. */
  memberKeys: string[]
  /** Optional linked BotGroup entry key (`${hostId}/${groupId}`) for one-click Squad Chat. */
  groupKey?: string | null
  /** Saved position in Manual sort; absent follows `sortBotsBySidebarOrder` (newest first). */
  sidebarOrder?: number
  createdAt: number
}

export function botSquadEntryId(squadId: string): string {
  return `${BOT_SQUAD_ENTRY_PREFIX}${squadId}`
}

export function isBotSquadEntryId(entryId: string): boolean {
  return entryId.startsWith(BOT_SQUAD_ENTRY_PREFIX)
}

const DISALLOWED_CHARS = /[\p{Cc}\p{Cf}]/u
const DISALLOWED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** Trims and rejects empty, over-long, control, or format-character squad names. */
export function normalizeBotSquadName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > BOT_SQUAD_NAME_MAX_LENGTH ||
    DISALLOWED_CHARS.test(trimmed)
  ) {
    return null
  }
  return trimmed
}

function normalizeEntryKey(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 && !DISALLOWED_KEYS.has(trimmed) && !DISALLOWED_CHARS.test(trimmed)
    ? trimmed
    : null
}

/** Drops malformed records and guarantees exclusive bot and linked-group membership across squads. */
export function normalizeBotSquads(value: unknown): BotSquad[] {
  if (!Array.isArray(value)) {
    return []
  }
  const squads: BotSquad[] = []
  const seenSquadIds = new Set<string>()
  const claimedBots = new Set<string>()
  const claimedGroups = new Set<string>()

  for (const candidate of value) {
    if (squads.length >= BOT_SQUAD_MAX_COUNT) {
      break
    }
    if (!candidate || typeof candidate !== 'object') {
      continue
    }
    const raw: Partial<Record<keyof BotSquad, unknown>> = candidate
    const id = normalizeEntryKey(raw.id)
    const name = normalizeBotSquadName(raw.name)
    if (!id || !name || seenSquadIds.has(id)) {
      continue
    }
    seenSquadIds.add(id)

    const memberKeys: string[] = []
    if (Array.isArray(raw.memberKeys)) {
      for (const candidateMember of raw.memberKeys) {
        if (memberKeys.length >= BOT_SQUAD_MAX_MEMBERS) {
          break
        }
        const key = normalizeEntryKey(candidateMember)
        if (!key || claimedBots.has(key)) {
          continue
        }
        claimedBots.add(key)
        memberKeys.push(key)
      }
    }

    const rawGroupKey = normalizeEntryKey(raw.groupKey)
    const groupKey = rawGroupKey && !claimedGroups.has(rawGroupKey) ? rawGroupKey : null
    if (groupKey) {
      claimedGroups.add(groupKey)
    }

    const sidebarOrder =
      typeof raw.sidebarOrder === 'number' &&
      Number.isInteger(raw.sidebarOrder) &&
      raw.sidebarOrder >= 0
        ? raw.sidebarOrder
        : undefined
    const createdAt =
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0

    squads.push({
      id,
      name,
      memberKeys,
      ...(groupKey ? { groupKey } : {}),
      ...(sidebarOrder !== undefined ? { sidebarOrder } : {}),
      createdAt
    })
  }

  return squads
}

export function normalizeBotSquadFolds(value: unknown): Record<string, BotSquadFold> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const result: Record<string, BotSquadFold> = {}
  for (const [key, fold] of Object.entries(value)) {
    const normalizedKey = normalizeEntryKey(key)
    if (normalizedKey && (fold === 'open' || fold === 'folded')) {
      result[normalizedKey] = fold
    }
  }
  return result
}

export function withBotSquadFold(
  folds: Readonly<Record<string, BotSquadFold>>,
  squadId: string,
  fold: BotSquadFold | null
): Record<string, BotSquadFold> {
  if (fold === null) {
    if (!(squadId in folds)) {
      return { ...folds }
    }
    const next = { ...folds }
    delete next[squadId]
    return next
  }
  if (folds[squadId] === fold) {
    return { ...folds }
  }
  return { ...folds, [squadId]: fold }
}

/** Drops fold entries for squads that no longer exist. */
export function pruneBotSquadFolds(
  folds: Readonly<Record<string, BotSquadFold>>,
  squads: readonly Pick<BotSquad, 'id'>[]
): Record<string, BotSquadFold> {
  const liveIds = new Set(squads.map((squad) => squad.id))
  const next: Record<string, BotSquadFold> = {}
  for (const [id, fold] of Object.entries(folds)) {
    if (liveIds.has(id)) {
      next[id] = fold
    }
  }
  return next
}

export function squadForBotKey(squads: readonly BotSquad[], botKey: string): BotSquad | null {
  return squads.find((squad) => squad.memberKeys.includes(botKey)) ?? null
}

/** Containing squad id for either a member bot key or a linked group chat key. */
export function squadIdForEntryKey(squads: readonly BotSquad[], entryKey: string): string | null {
  for (const squad of squads) {
    if (squad.memberKeys.includes(entryKey) || squad.groupKey === entryKey) {
      return squad.id
    }
  }
  return null
}

function deduplicateMemberKeys(memberKeys: readonly string[]): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const key of memberKeys) {
    const normalized = normalizeEntryKey(key)
    if (normalized && !seen.has(normalized) && unique.length < BOT_SQUAD_MAX_MEMBERS) {
      seen.add(normalized)
      unique.push(normalized)
    }
  }
  return unique
}

export function createBotSquad(
  squads: readonly BotSquad[],
  input: {
    id: string
    name: string
    memberKeys?: readonly string[]
    groupKey?: string | null
    now?: number
  }
): BotSquad[] {
  if (squads.length >= BOT_SQUAD_MAX_COUNT) {
    return [...squads]
  }
  const id = normalizeEntryKey(input.id)
  const name = normalizeBotSquadName(input.name)
  if (!id || !name || squads.some((squad) => squad.id === id)) {
    return [...squads]
  }
  const uniqueMembers = deduplicateMemberKeys(input.memberKeys ?? [])
  const pickedSet = new Set(uniqueMembers)
  const groupKey = normalizeEntryKey(input.groupKey)
  const cleaned = squads.map((squad) => ({
    ...squad,
    memberKeys: squad.memberKeys.filter((key) => !pickedSet.has(key)),
    ...(groupKey && squad.groupKey === groupKey ? { groupKey: null } : {})
  }))
  const created: BotSquad = {
    id,
    name,
    memberKeys: uniqueMembers,
    ...(groupKey ? { groupKey } : {}),
    createdAt: input.now ?? Date.now()
  }
  return [created, ...cleaned]
}

export function renameBotSquad(
  squads: readonly BotSquad[],
  squadId: string,
  name: string
): BotSquad[] {
  const normalized = normalizeBotSquadName(name)
  if (!normalized) {
    return [...squads]
  }
  return squads.map((squad) => (squad.id === squadId ? { ...squad, name: normalized } : squad))
}

export function updateBotSquadMembers(
  squads: readonly BotSquad[],
  squadId: string,
  memberKeys: readonly string[]
): BotSquad[] {
  if (!squads.some((squad) => squad.id === squadId)) {
    return [...squads]
  }
  const uniqueMembers = deduplicateMemberKeys(memberKeys)
  const pickedSet = new Set(uniqueMembers)
  return squads.map((squad) =>
    squad.id === squadId
      ? { ...squad, memberKeys: uniqueMembers }
      : { ...squad, memberKeys: squad.memberKeys.filter((key) => !pickedSet.has(key)) }
  )
}

/** Deletes a squad; all member bots and any linked group chat return to top level automatically. */
export function deleteBotSquad(squads: readonly BotSquad[], squadId: string): BotSquad[] {
  return squads.filter((squad) => squad.id !== squadId)
}

/** Moves a bot into `targetSquadId`, or back to top level when `targetSquadId` is null. */
export function assignBotToSquad(
  squads: readonly BotSquad[],
  botKey: string,
  targetSquadId: string | null
): BotSquad[] {
  const normalizedKey = normalizeEntryKey(botKey)
  if (!normalizedKey) {
    return [...squads]
  }
  if (targetSquadId !== null) {
    const target = squads.find((squad) => squad.id === targetSquadId)
    if (
      !target ||
      (!target.memberKeys.includes(normalizedKey) &&
        target.memberKeys.length >= BOT_SQUAD_MAX_MEMBERS)
    ) {
      return [...squads]
    }
  }
  return squads.map((squad) => {
    const without = squad.memberKeys.filter((key) => key !== normalizedKey)
    if (squad.id === targetSquadId) {
      return { ...squad, memberKeys: [...without, normalizedKey] }
    }
    return without.length === squad.memberKeys.length ? squad : { ...squad, memberKeys: without }
  })
}

export function linkBotSquadGroup(
  squads: readonly BotSquad[],
  squadId: string,
  groupKey: string | null
): BotSquad[] {
  if (!squads.some((squad) => squad.id === squadId)) {
    return [...squads]
  }
  const normalizedGroup = normalizeEntryKey(groupKey)
  return squads.map((squad) => {
    if (squad.id === squadId) {
      const next = { ...squad }
      if (normalizedGroup) {
        next.groupKey = normalizedGroup
      } else {
        delete next.groupKey
      }
      return next
    }
    if (normalizedGroup && squad.groupKey === normalizedGroup) {
      const next = { ...squad }
      delete next.groupKey
      return next
    }
    return squad
  })
}

export function reorderBotSquad(
  squads: readonly BotSquad[],
  squadId: string,
  sidebarOrder: number
): BotSquad[] {
  if (!Number.isInteger(sidebarOrder) || sidebarOrder < 0) {
    return [...squads]
  }
  return squads.map((squad) => (squad.id === squadId ? { ...squad, sidebarOrder } : squad))
}
