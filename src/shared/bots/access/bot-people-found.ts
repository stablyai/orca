// What each chat app's people read becomes in Who can ask, on the desktop and the phone.
import type { BotMember } from '../../bot-types'
import type {
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordRole
} from '../../connector-bot-discord-contract'
import type { ConnectorLarkPeopleResult } from '../../connector-bot-lark-contract'
import type { ConnectorTelegramPeopleResult } from '../../connector-bot-telegram-contract'

export type BotPersonFound = {
  id: string
  name: string
  handle?: string
  avatarUrl?: string
  /** Another app's bot user. */
  app?: true
  /** A Discord role, with its 24-bit colour. */
  role?: true
  /** A Feishu/Lark group. */
  group?: true
  color?: number
}
export type BotPeopleFound = {
  members: BotPersonFound[]
  complete: boolean
  /** Whether the app may search the whole company by name; absent when that isn't known. */
  findsColleagues?: boolean
  /** Part of the search didn't answer, so `members` is only what else was found. */
  searchFailed?: true
}

export const telegramPeopleFound = ({ people }: ConnectorTelegramPeopleResult): BotPeopleFound => ({
  members: people.map((person) => ({
    id: person.userId,
    name: person.name,
    ...(person.username ? { handle: `@${person.username.replace(/^@+/, '')}` } : {}),
    ...(person.app ? { app: true as const } : {})
  })),
  complete: true
})

/** The roles someone can be given; @everyone is not one. */
export const discordServerRoles = (roles: readonly ConnectorDiscordRole[], guildId: string) =>
  roles.filter(
    ({ id, name }) =>
      id !== `&${guildId}` && id !== guildId && name.trim().toLowerCase() !== '@everyone'
  )

export function discordPeopleFound(
  guildId: string,
  { roles, people, complete }: ConnectorDiscordPeopleResponse
): BotPeopleFound {
  return {
    members: [
      ...discordServerRoles(roles, guildId)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({
          id: role.id.startsWith('&') ? role.id : `&${role.id}`,
          name: role.name.startsWith('@') ? role.name : `@${role.name}`,
          role: true as const,
          color: role.color
        })),
      ...people.map((person) => ({
        id: person.id,
        name: person.name || person.handle || person.id,
        ...(person.handle ? { handle: person.handle } : {}),
        ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {})
      }))
    ],
    complete
  }
}

/** Two groups, or two people, can share a name; the ends of the id say which this is. */
const larkName = (id: string, name: string, shared = false): string =>
  name && shared ? `${name.trim()} (${id.slice(0, 3)}…${id.slice(-6)})` : name || id

// Someone saved with the ends of their id still has the same name.
const nameKey = (name: string): string =>
  name
    .replace(/ \(ou_…\w{6}\)$/, '')
    .trim()
    .normalize('NFKC')
    .toLowerCase()

/** `listed`: who can already ask, so a found namesake of theirs is told apart too. */
export const larkPeopleFound = (
  found: ConnectorLarkPeopleResult,
  listed: readonly BotMember[]
): BotPeopleFound => {
  const idByName = new Map<string, string>()
  const shared = new Set<string>()
  for (const { id, name } of [...listed, ...found.people.map((p) => ({ ...p, id: p.openId }))]) {
    const key = nameKey(name)
    if ((idByName.get(key) ?? id) !== id) {
      shared.add(key)
    }
    idByName.set(key, id)
  }
  return {
    members: [
      ...(found.groups ?? []).map((group) => ({
        id: group.chatId,
        name: larkName(group.chatId, group.name, group.nameShared),
        group: true as const
      })),
      ...found.people.map((person) => ({
        id: person.openId,
        name: larkName(person.openId, person.name, shared.has(nameKey(person.name))),
        ...(person.app ? { app: true as const } : {})
      }))
    ],
    complete: found.complete ?? true,
    ...(found.findsColleagues !== undefined ? { findsColleagues: found.findsColleagues } : {}),
    ...(found.searchFailed ? { searchFailed: true as const } : {})
  }
}

/** A found person as the bot saves them: their picture is kept, their handle isn't. */
export const foundAsMember = (
  found: BotPersonFound,
  stamp: Pick<BotMember, 'source' | 'workspaceId'>
): BotMember => ({
  id: found.id,
  name: found.name,
  ...(found.avatarUrl ? { avatarUrl: found.avatarUrl } : {}),
  ...(found.app ? { kind: 'app' as const } : {}),
  ...(found.role ? { kind: 'role' as const } : {}),
  ...(found.group ? { kind: 'group' as const } : {}),
  ...stamp
})
