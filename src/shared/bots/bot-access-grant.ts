import type { Bot, BotMember } from '../bot-types'
import type { BotAccessConnector } from './bot-access-reach'
import { botChatPeople } from './bot-chat-people'

/** Who is about to get access, and the connector they would ask from. */
export type BotAccessGrant = {
  botName: string
  /** identity: who the connector says they are (handle, real name or email), when asked from a request. */
  people: readonly {
    id: string
    name: string
    identity?: string
    app?: true
    role?: true
    group?: true
  }[]
  connector: string
  /** The connector's workspace, when it has one, e.g. a Slack workspace. */
  workspace: string | null
}

/** What the access confirm states before a grant; each side words it. */
export type BotAccessGrantFacts = {
  /** The one person being added; null when several are. */
  person: string | null
  /** What the title calls the one being added: a person's first name, else the whole name; null when several. */
  firstName: string | null
  /** Everyone being added, by name, in order. */
  names: string[]
  count: number
  /** The one person's connector identity, when known. */
  identity: string | null
}

export function botAccessGrantFacts(grant: BotAccessGrant): BotAccessGrantFacts {
  const one = grant.people.length === 1 ? grant.people[0] : undefined
  return {
    person: one?.name ?? null,
    firstName: one ? titleName(one) : null,
    names: grant.people.map((person) => person.name),
    count: grant.people.length,
    identity: one?.identity ?? null
  }
}

/** A person or a Discord role's holders can answer a prompt; an app can't, and a group may only ask. */
export const botMemberApproves = ({ kind }: Pick<BotMember, 'kind'>): boolean =>
  kind === undefined || kind === 'role'

/** Teammates it is shared with can approve too; Telegram and Lark check only Who can ask. */
export const botSharedApproves = (
  bot: Pick<Bot, 'shares'>,
  connector: BotAccessConnector
): boolean => connector !== 'telegram' && connector !== 'lark' && botChatPeople(bot).length > 0

/** The sentence that says who can approve once `people` are added. */
export type BotAccessApproval =
  | { id: 'confirmApproveOne' | 'confirmApproveOnlyOne'; person: string }
  | { id: 'confirmApproveMany' | 'confirmApproveOnlyInvited' | 'confirmApproveOwnerOnly' }

/** invited: a person already on the list, or a teammate, can approve too. */
export function botAccessApproval(
  people: BotAccessGrant['people'],
  invited: boolean
): BotAccessApproval {
  const approvers = people.filter((person) => !person.app && !person.group)
  const one = approvers.length === 1 ? titleName(approvers[0]) : null
  if (approvers.length === people.length) {
    return one === null ? { id: 'confirmApproveMany' } : { id: 'confirmApproveOne', person: one }
  }
  if (invited || approvers.length > 1) {
    return { id: 'confirmApproveOnlyInvited' }
  }
  return one === null
    ? { id: 'confirmApproveOwnerOnly' }
    : { id: 'confirmApproveOnlyOne', person: one }
}

/** A person's first name, or a one-word name or handle whole; an app, role or group keeps its name. */
function titleName({ name, app, role, group }: BotAccessGrant['people'][number]): string {
  return app || role || group ? name : name.trim().split(/\s+/)[0] || name
}
