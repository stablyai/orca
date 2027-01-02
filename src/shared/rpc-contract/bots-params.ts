import { botTidyUp, patchTidyUp } from '../bots/soul-memory/bot-tidy-up'
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BotAgentSchema,
  botLinearWorkspaces,
  botMemberSource,
  botSlackApps,
  withoutBotMember,
  withSlackMembersTagged,
  type Bot,
  type BotMember
} from '../bot-types'
import { botMembersFullError, planBotMemberAdds } from '../bots/access/bot-member-capacity'
import { BotTakeOverSchema } from '../bots/work/bot-take-over'
import { botLookAround, patchLookAround } from '../bots/look-around/bot-look-around'
import { withBotOfferAnswer } from '../bots/requests/bot-offer-answers'
import {
  type BotCancelledWait,
  withBotCancelledWait
} from '../bots/automations/bot-cancelled-waits'
import { withUnrecordedBotHomeAgents } from '../bots/chats/bot-home-of'
import { OptionalBoolean, OptionalString, requiredString } from './rpc-param-primitives'
import { Identifier } from './structured-agent-session/structured-agent-session-identifiers'
import type { BotCreate, BotDelete, BotUpdate } from './bots-lifecycle-params'

export * from './bots-lifecycle-params'

/** The bot's Activity rows, as its host builds them. */
export const BotActivityRead = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id') })
)

/** The bot's chats with their workers; with `chatId`, that chat's next finished workers after `finishedAfter`. */
export const BotChatTreeRead = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    chatId: z.string().optional(),
    /** The last finished worker shown (its settledAt and key); absent reads from the newest. */
    finishedAfter: z.object({ at: z.number(), key: z.string() }).optional()
  })
)
export type BotChatTreeParams = z.infer<typeof BotChatTreeRead>

/** Every chat and worker of the bot matched on its host: names, last messages and, with the session
 *  index on, conversation text. */
export const BotChatSearch = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    query: z.string().min(1).max(200),
    limit: z.number().int().positive().max(100).optional(),
    /** Only this person's chats, before the limit: null the owner's, else a teammate's account. */
    person: z.string().nullable().optional()
  })
)
export type BotChatSearchParams = z.infer<typeof BotChatSearch>

/** Each bot's own side chats; `botIds` answers only those (a notice named them), absent every bot. */
export const BOT_CHATS_OWN_MAX_IDS = 500
export const BotChatsOwn = lazyZodSchema(() =>
  z.object({
    botIds: z.array(z.string().min(1)).max(BOT_CHATS_OWN_MAX_IDS).optional()
  })
)

/** Chats the owner opened on a client without a reveal (their tab already open); their bot threads stop being new. */
export const BotChatsSeen = lazyZodSchema(() =>
  z.object({ sessionIds: z.array(z.string().min(1)).max(100) })
)

/** The bot's Chat: open it (created on first use), or reset it to a new conversation. */
export const BotChat = lazyZodSchema(() => z.object({ botId: requiredString('Missing bot id') }))

/** New Home Chat. `orca bot new-chat` from a bot's own chat names it by that chat instead. */
export const BotChatReset = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    callerSessionId: OptionalString
  })
)

/** A fact to take out of a bot's MEMORY.md, by its words; from a bot's own chat with no botId,
 *  that bot's. */
export const BotMemoryForget = lazyZodSchema(() =>
  BotChatReset.extend({
    fact: requiredString('Missing fact')
  })
)

/** From Settings: a new fact, or `fact` (its words as they are) reworded to `text`. */
export const BotMemoryEdit = lazyZodSchema(() =>
  BotChat.extend({
    fact: OptionalString,
    text: requiredString('Missing text')
  })
)

/** One row of a bot's memory history to undo. */
export const BotMemoryUndo = lazyZodSchema(() =>
  BotChat.extend({ id: requiredString('Missing change id') })
)

/** The calling bot's own asks, named by its run's token; there is no way to name another bot's. */
export const BotAsks = lazyZodSchema(() => z.object({ botToken: OptionalString }))

/** A bot's chats; from a bot's own chat with no botId, that bot's, with the calling chat marked. */
export const BotChats = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    callerSessionId: OptionalString,
    /** The CLI lists conversations. Mention pickers also need reachable workers. */
    excludeWorkers: OptionalBoolean,
    /** Closed chats too. */
    all: OptionalBoolean
  })
)

/** Adopts an existing continuation chat in the bot's home folder as its new owner Home Chat. */
export const BotChatAdoptContinuedHome = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    replacedSessionId: requiredString('Missing replaced session id'),
    nextSessionId: requiredString('Missing next session id')
  })
)

/** One of a bot's chats, by the id `orca bot chats` prints, given its tab in the bot's home again. */
export const BotChatOpen = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    /** The bot by id or name, resolved by the host from its roster alone. */
    bot: OptionalString,
    callerSessionId: OptionalString,
    chatId: requiredString('Missing chat id'),
    /** Make it the active tab; otherwise the tab is shown without taking focus. */
    focus: OptionalBoolean
  })
)

/** Some of a bot's chats, by the ids `orca bot chats` prints, closed with their history kept. */
export const BotChatsClose = lazyZodSchema(() =>
  z.object({
    /** The bot by id or name, resolved by the host from its roster alone. */
    bot: OptionalString,
    callerSessionId: OptionalString,
    chatIds: z.array(z.string().min(1)).min(1).max(100)
  })
)

/** Shares one of the caller's chats with exactly these people who have the bot; nobody, to stop. */
export const BotChatsShare = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    chatId: requiredString('Missing chat id'),
    everyone: z.boolean(),
    accountIds: z.array(z.string().min(1)).max(100)
  })
)

/** Every bot with what it is for; run from a bot's chat, that bot is marked as itself. */
/** `allComputers`: the paired servers' bots too, after this host's own; `withoutChats`: no Chats
 *  line, so no bot's chats are read. */
export const BotRoster = lazyZodSchema(() =>
  z.object({
    callerSessionId: OptionalString,
    callerTerminalHandle: OptionalString,
    allComputers: z.boolean().optional(),
    withoutChats: z.boolean().optional()
  })
)

/** A new conversation with the bot; `agent` runs it on another of the agents a bot can be.
 *  `newChatId` keeps starts with a first message separate until delivery and identifies retries. */
export const BotSessionStart = lazyZodSchema(() =>
  BotChat.extend({
    agent: BotAgentSchema.optional(),
    tabGroupId: Identifier('Invalid group id').optional(),
    newChatId: z.string().min(1).max(128).optional()
  })
)

const DefinitionPickNames = lazyZodSchema(() =>
  z.array(z.string().min(1).max(200)).max(64).optional()
)

/** A bot's linked Folder Projects as the host resolves them now; from a bot's chat, `--bot` may be omitted. */
export const BotLinkedProjects = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    callerSessionId: OptionalString
  })
)

export const BotLinkedProjectLink = lazyZodSchema(() =>
  BotLinkedProjects.extend({
    project: requiredString('Missing project id or name'),
    /** Existing linked project id or name to replace atomically (relink an unresolved link). */
    replace: OptionalString
  })
)

export const BotLinkedProjectUnlink = lazyZodSchema(() =>
  BotLinkedProjects.extend({
    project: requiredString('Missing project id or name')
  })
)

/** Save a bot's portable definition (role, own skills, selected memories and project links) into a directory. */
export const BotDefinitionExport = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    directory: requiredString('Missing backup directory'),
    skills: DefinitionPickNames,
    memory: DefinitionPickNames
  })
)

/** Restore a new bot from a saved definition file; project links arrive unresolved when absent here. */
export const BotDefinitionRestore = lazyZodSchema(() =>
  z.object({
    filePath: requiredString('Missing backup file'),
    agent: BotAgentSchema.optional()
  })
)

/** The owner handed the bot a workspace, already moved under its home: Orca tells the bot in its Home
 *  (a bot just made for it) or in a new chat. */
export const BotTakeOverParams = lazyZodSchema(() =>
  BotChat.extend({
    chat: z.enum(['home', 'new']),
    takeOver: BotTakeOverSchema
  })
)

export type BotCreateParams = z.infer<typeof BotCreate>
export type BotUpdateParams = z.infer<typeof BotUpdate>
/** What the host itself may change: an update, the Google toggle, which only google.bot.set sets,
 *  or the host MCP list, which only bots.tools.setHostMcpServers sets. */
export type BotHostUpdates = Omit<BotUpdateParams['updates'], 'setupEdit'> &
  Pick<Bot, 'google' | 'googleAccounts' | 'hostMcpServers'> &
  Pick<
    Bot,
    | 'acceptedOffers'
    | 'handedPairedWorkspaces'
    | 'linkedProjects'
    | 'itemsSeen'
    | 'itemsCleared'
    | 'itemActivityMarks'
    | 'shares'
    | 'slackPending'
    | 'slackRemoved'
    | 'teamsCompanies'
    | 'pluginAccounts'
    | 'pastOwners'
    | 'projectByTeammate'
  > & {
    /** Host-only: a wait of this bot's was cancelled. */
    cancelledWait?: BotCancelledWait
  }
export type BotDeleteParams = z.infer<typeof BotDelete>
export { BotAvatarRead, BotAvatarUpload } from './bot-avatar-params'
export type BotSessionStartParams = z.infer<typeof BotSessionStart>
/** A run that couldn't start, sent again from its card in that chat. */
export const BotRunSendAgainParams = lazyZodSchema(() =>
  BotChat.extend({
    sessionId: requiredString('Missing session id'),
    runId: requiredString('Missing run id')
  })
)

export type BotTakeOverParams = z.infer<typeof BotTakeOverParams>
export type BotChatResetParams = z.infer<typeof BotChatReset>

/** Who can ask after the people an update takes off and adds, applied to the list the host has now.
 *  Throws botMembersFullError, saving nothing, when an add would pass a limit. */
function applyBotMemberUpdates(
  members: readonly BotMember[],
  updates: Pick<BotUpdateParams['updates'], 'removeMember' | 'removeMembers' | 'addMembers'>
): BotMember[] {
  const { removeMember, removeMembers = [], addMembers = [] } = updates
  let next = [...members]
  for (const key of [...(removeMember ? [removeMember] : []), ...removeMembers]) {
    next = withoutBotMember(next, key)
  }
  const plan = planBotMemberAdds(next, addMembers)
  if (!plan.ok) {
    throw botMembersFullError(plan.full)
  }
  return plan.members
}

/** The people but those of `source` in a workspace the bot is no longer in. */
function membersStillIn(
  members: readonly BotMember[],
  source: string,
  workspaceIds: readonly string[]
): BotMember[] {
  const kept = new Set(workspaceIds)
  return members.filter(
    (member) =>
      botMemberSource(member) !== source ||
      member.workspaceId === undefined ||
      kept.has(member.workspaceId)
  )
}

/** A null permission mode clears the override, so the bot's chats follow the native chat default. */
export function applyBotUpdates(bot: Bot, updates: BotHostUpdates): Bot {
  const {
    permissionMode,
    launch,
    projectId,
    removeMember,
    removeMembers,
    addMembers,
    lookAround,
    tidyUp,
    offerAnswer,
    cancelledWait,
    lookAtRevision,
    lookAtEpoch,
    codeWork,
    questions,
    ...rest
  } = updates
  const next: Bot = {
    ...bot,
    ...rest,
    ...(codeWork !== undefined ? { codeWork: codeWork ?? undefined } : {}),
    ...(questions !== undefined ? { questions: questions ?? undefined } : {})
  }
  if (projectId === null) {
    delete next.projectId
  } else if (projectId !== undefined) {
    next.projectId = projectId
  }
  if (
    bot.generatedOverMascot &&
    lookAtRevision !== undefined &&
    lookAtEpoch === bot.avatarRevisionEpoch &&
    lookAtRevision === (bot.avatarRevision ?? 0) - 1 &&
    updates.avatar === undefined &&
    (updates.avatarColor !== undefined || updates.avatarOutfit !== undefined)
  ) {
    next.avatar = bot.generatedOverMascot
  }
  if (offerAnswer) {
    next.offerAnswers = withBotOfferAnswer(bot.offerAnswers, offerAnswer)
  }
  if (cancelledWait) {
    next.cancelledWaits = withBotCancelledWait(bot.cancelledWaits, cancelledWait)
  }
  if (lookAround) {
    next.lookAround = patchLookAround(botLookAround(bot), lookAround, Date.now())
  }
  if (tidyUp) {
    next.tidyUp = patchTidyUp(botTidyUp(bot), tidyUp, Date.now())
  }
  next.members = applyBotMemberUpdates(next.members, { removeMember, removeMembers, addMembers })
  // `slack` and `linear` mirror the first of their lists, for readers that know one workspace.
  if (rest.slackApps) {
    next.slack = rest.slackApps[0] ?? null
  } else if (rest.slack !== undefined) {
    next.slackApps = rest.slack ? [rest.slack] : []
  }
  if (next.slackApps) {
    // A workspace's people go with it, so a removed workspace never hands them to another.
    // Untagged people are the first workspace's as it was before this update.
    const first = botSlackApps(bot)[0] ?? botSlackApps(next)[0]
    const tagged = withSlackMembersTagged({
      members: next.members,
      slack: null,
      slackApps: first ? [first] : []
    }).members
    const teamIds = next.slackApps.map((app) => app.teamId)
    next.members = membersStillIn(tagged, 'slack', teamIds)
  }
  if (rest.linearWorkspaces) {
    next.linear = rest.linearWorkspaces[0] ?? null
  } else if (rest.linear !== undefined) {
    next.linearWorkspaces = rest.linear ? [rest.linear] : []
  }
  // People go with their server, company or app, as Slack's go with their workspace.
  if (rest.linearWorkspaces || rest.linear !== undefined) {
    const workspaceIds = botLinearWorkspaces(next).map((workspace) => workspace.workspaceId)
    next.members = membersStillIn(next.members, 'linear', workspaceIds)
  }
  if (rest.github !== undefined) {
    const removedIds = rest.github?.removedInstallationIds ?? []
    next.members = next.members.filter(
      (member) =>
        botMemberSource(member) !== 'github' ||
        (rest.github !== null && !removedIds.includes(member.workspaceId ?? ''))
    )
  }
  if (rest.discordServers) {
    const guildIds = rest.discordServers.map((server) => server.guildId)
    next.members = membersStillIn(next.members, 'discord', guildIds)
  }
  if (next.teamsCompanies) {
    // On every update, as Slack's: an add that lands after a disconnect lets nobody in later.
    const companyIds = next.teamsCompanies.map((company) => company.companyId)
    next.members = membersStillIn(next.members, 'teams', companyIds)
  }
  if (next.pluginAccounts) {
    const accountIds = next.pluginAccounts.map((account) => account.id)
    next.members = membersStillIn(next.members, 'plugin', accountIds)
  }
  if (rest.telegramBots) {
    const telegramBotIds = rest.telegramBots.map((entry) => entry.telegramBotId)
    next.members = membersStillIn(next.members, 'telegram', telegramBotIds)
  }
  if (rest.larkApps) {
    const appIds = rest.larkApps.map((app) => app.appId)
    next.members = membersStillIn(next.members, 'lark', appIds)
  }
  if (permissionMode === null) {
    delete next.permissionMode
  } else if (permissionMode !== undefined) {
    next.permissionMode = permissionMode
  }
  if (launch) {
    next.launch = launch
  } else if (launch === null || (rest.agent !== undefined && rest.agent !== bot.agent)) {
    delete next.launch
  }
  return rest.agent !== undefined && rest.agent !== bot.agent
    ? withUnrecordedBotHomeAgents(next, bot.agent)
    : next
}
