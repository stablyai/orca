// Add people as one list of ticks, on the desktop and the phone: who can ask already comes first, ticked;
// then who can be added. A tick is only a wish until Save sends what differs from the newest saved list.
import { BOT_MAX_MEMBERS, botMemberSource, type BotMember } from '../../bot-types'
import type { BotPersonFound } from './bot-people-found'

/** The boxes the owner pressed, by person; every other box shows what is saved. */
export type BotMemberTicks = ReadonlyMap<string, { member: BotMember; on: boolean }>

/** `ticks` without those that say what is saved already: kept, one would undo a later change made
 *  elsewhere. The same map when there are none. */
export function openMemberTicks(
  ticks: BotMemberTicks,
  listed: readonly BotMember[]
): BotMemberTicks {
  const saved = new Set(listed.map((member) => member.id))
  const open = [...ticks].filter(([id, { on }]) => on !== saved.has(id))
  return open.length === ticks.size ? ticks : new Map(open)
}

export type BotMemberChanges = { added: BotMember[]; removed: BotMember[] }

/** What a save sends: worked out by id against the people listed now, so another's change is kept. */
export function memberTickChanges(
  listed: readonly BotMember[],
  ticks: BotMemberTicks
): BotMemberChanges {
  const saved = new Set(listed.map((member) => member.id))
  return {
    added: [...ticks.values()]
      .filter(({ member, on }) => on && !saved.has(member.id))
      .map(({ member }) => member),
    removed: listed.filter((member) => ticks.get(member.id)?.on === false)
  }
}

/** A person's place on the host's list. */
export const botMemberKey = (member: BotMember) => ({
  id: member.id,
  source: botMemberSource(member),
  ...(member.workspaceId ? { workspaceId: member.workspaceId } : {})
})

/** The most people this list takes now, and whether the ticks reach it. */
export function memberTickRoom(
  members: number,
  listed: number,
  max: number,
  { added, removed }: BotMemberChanges
): { cap: number; full: boolean } {
  const cap = Math.min(max, BOT_MAX_MEMBERS - members + listed)
  return { cap, full: listed + added.length - removed.length >= cap }
}

/** The rows, in an order no tick changes. `first`: whom it opened with, then anyone saved or ticked
 *  since whom this search doesn't find. `found`: whom one can add. */
export function memberTickRows(list: {
  opened: readonly BotMember[]
  listed: readonly BotMember[]
  ticks: BotMemberTicks
  found: readonly BotPersonFound[]
  isOwner: (id: string) => boolean
  /** Whether the search text fits a person's name; all fit an empty one. */
  matches: (member: BotMember) => boolean
}): { first: BotMember[]; found: BotPersonFound[] } {
  const foundIds = new Set(list.found.map((person) => person.id))
  const first = new Map(list.opened.map((member) => [member.id, member]))
  const ticked = [...list.ticks.values()].filter(({ on }) => on).map(({ member }) => member)
  for (const member of [...list.listed, ...ticked]) {
    if (!foundIds.has(member.id) && !first.has(member.id)) {
      first.set(member.id, member)
    }
  }
  return {
    first: [...first.values()].filter(
      (member) => !list.isOwner(member.id) && (list.matches(member) || foundIds.has(member.id))
    ),
    found: list.found.filter((person) => !first.has(person.id) && !list.isOwner(person.id))
  }
}
