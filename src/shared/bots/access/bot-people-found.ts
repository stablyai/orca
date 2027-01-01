// What each chat app's people read becomes in Who can ask, on the desktop and the phone.
import type { BotMember } from '../../bot-types'
import type {
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordRole
} from '../../connector-bot-discord-contract'
import type { ConnectorLarkPeopleResult } from '../../connector-bot-lark-contract'
import type { ConnectorBotTeamsPeopleResponse } from '../../connector-bot-teams-contract'
import type { ConnectorTelegramPeopleResult } from '../../connector-bot-telegram-contract'
import type { ConnectorWeComPeopleResult } from '../../connector-bot-wecom-contract'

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

export const teamsPeopleFound = ({
  people,
  complete
}: ConnectorBotTeamsPeopleResponse): BotPeopleFound => ({
  members: people.map(({ id, name, detail }) => ({
    id,
    name: name || detail || id,
    ...(detail ? { handle: detail } : {})
  })),
  complete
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

const isLarkPerson = (id: string): boolean => id.startsWith('ou_')
const withoutLarkId = (name: string): string => name.replace(/ \(ou_…\w{6}\)$/, '')

/** `people` with the ends of their Feishu/Lark id where someone else in `everyone` has their name. */
export function tellNamesakesApart<T extends { id: string; name: string }>(
  people: readonly T[],
  everyone: Iterable<{ id: string; name: string }>
): T[] {
  const nameKey = (name: string): string =>
    withoutLarkId(name).trim().normalize('NFKC').toLowerCase()
  const idByName = new Map<string, string>()
  const shared = new Set<string>()
  for (const { id, name } of everyone) {
    if (!isLarkPerson(id)) {
      continue
    }
    const key = nameKey(name)
    if ((idByName.get(key) ?? id) !== id) {
      shared.add(key)
    }
    idByName.set(key, id)
  }
  return people.map((person) =>
    isLarkPerson(person.id) && shared.has(nameKey(person.name))
      ? { ...person, name: larkName(person.id, withoutLarkId(person.name), true) }
      : person
  )
}

export const larkPeopleFound = (found: ConnectorLarkPeopleResult): BotPeopleFound => ({
  members: [
    ...(found.groups ?? []).map((group) => ({
      id: group.chatId,
      name: larkName(group.chatId, group.name, group.nameShared),
      group: true as const
    })),
    ...found.people.map((person) => ({
      id: person.openId,
      name: person.name || person.openId,
      ...(person.app ? { app: true as const } : {})
    }))
  ],
  complete: found.complete ?? true,
  ...(found.findsColleagues !== undefined ? { findsColleagues: found.findsColleagues } : {}),
  ...(found.searchFailed ? { searchFailed: true as const } : {})
})

export const wecomPeopleFound = (
  found: ConnectorWeComPeopleResult,
  includeGroups = true
): BotPeopleFound => ({
  members: [
    ...found.people.map((person) => ({
      id: person.userId,
      name: person.name || person.userId,
      handle: person.userId
    })),
    ...(includeGroups
      ? (found.groups ?? []).map((group) => ({
          id: group.chatId,
          name: group.name || group.chatId,
          group: true as const
        }))
      : [])
  ],
  complete: true
})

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
