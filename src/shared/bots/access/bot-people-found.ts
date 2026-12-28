// What each chat app's people read becomes in Who can ask, on the desktop and the phone.
import type { BotMember } from '../../bot-types'
import type {
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordRole
} from '../../connector-bot-discord-contract'
import type {
  ConnectorLarkGroup,
  ConnectorLarkPeopleResult
} from '../../connector-bot-lark-contract'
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

/** Two groups can share a name; the ends of its Chat ID, as its own settings show it, say which this is. */
const larkGroupName = ({ chatId, name, nameShared }: ConnectorLarkGroup): string =>
  name && nameShared ? `${name.trim()} (${chatId.slice(0, 3)}…${chatId.slice(-6)})` : name || chatId

export const larkPeopleFound = (found: ConnectorLarkPeopleResult): BotPeopleFound => ({
  members: [
    ...(found.groups ?? []).map((group) => ({
      id: group.chatId,
      name: larkGroupName(group),
      group: true as const
    })),
    ...found.people.map((person) => ({
      id: person.openId,
      name: person.name || person.openId,
      ...(person.app ? { app: true as const } : {})
    }))
  ],
  complete: found.complete ?? true,
  ...(found.findsColleagues !== undefined ? { findsColleagues: found.findsColleagues } : {})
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
