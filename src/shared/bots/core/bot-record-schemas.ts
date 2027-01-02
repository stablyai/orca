import {
  BotCodeWorkSchema,
  BotQuestionsSchema,
  BotWorkChoicesSchema
} from '../settings/bot-work-choices'
import * as z from 'zod'
import { BotImportedFromSchema } from '../create/bot-import'
import { BotSharedFromSchema } from '../sharing/bot-shared-from'
import { AGENT_CHAT_PERMISSION_MODES } from '../../agent-launch/permissions/agent-chat-permission-mode'
import { optionalConnectorAvatarUrl } from '../../connector-message-asker'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { BotLookAroundSchema } from '../look-around/bot-look-around'
import { BotLaunchSchema } from '../chats/bot-launch'
import { BotTidyUpSchema } from '../soul-memory/bot-tidy-up'
import { BotOfferAnswerSchema } from '../requests/bot-offer-answers'
import { BotCancelledWaitSchema } from '../automations/bot-cancelled-waits'
import { BotAvatarColorSchema } from '../avatars/bot-avatar-color'
import { BotStoredOutfitSchema } from '../avatars/bot-avatar-outfit'
import {
  BotSharePeopleFields,
  BotSharesSchema,
  botItemActivityMarksSchema
} from '../sharing/bot-team-shares'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { DISCORD_SNOWFLAKE_PATTERN } from '../../connector-bot-discord-contract'
import { BOT_AGENTS, BotAgentSchema, type BuiltInBotAgent } from './bot-agents'
import { TELEGRAM_NUMERIC_ID_PATTERN } from '../../connector-bot-telegram-contract'
import { LarkRegionSchema } from '../../connector-bot-lark-contract'
import { BOT_TEAMS_STATES, TeamsCompanyDomain, TeamsId } from '../../connector-bot-teams-contract'
import { salvagingArray } from '../../validation/zod-salvage'
import { BOT_FALLBACK_MODES } from '../bot-fallback-agents'
import { SavedBotFallbackEntriesSchema } from '../bot-fallback-entry-schema'

export {
  BOT_AGENTS,
  BotAgentSchema,
  isValidBotAgent,
  type BotAgent,
  type BuiltInBotAgent
} from './bot-agents'

/** A new bot's automatic agent, by priority: Antigravity is listed right after Codex for display only. */
export const BOT_NEW_AGENT_PRIORITY: readonly BuiltInBotAgent[] = BOT_AGENTS.flatMap((agent) =>
  agent === 'antigravity' ? [] : agent === 'pi' ? [agent, 'antigravity' as const] : [agent]
)

export const BOT_NAME_MAX_LENGTH = 64
export const BOT_HANDED_PAIRED_WORKSPACES_MAX = 50
export const BOT_MAX_MEMBERS = 200

const BotNameText = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .max(BOT_NAME_MAX_LENGTH)
    // The name is written into the bot's files; a line break would forge their structure.
    .refine((name) => !/\p{Cc}/u.test(name), 'Bot names cannot contain control characters')
)

export const BotNameSchema = lazyZodSchema(() =>
  BotNameText.refine((name) => name.length > 0, 'Missing bot name')
)

/** A new bot's name; empty names it `UNNAMED_BOT_NAME`, numbered past the host's bots that hold it. */
export const NewBotNameSchema = BotNameText

/** A person the owner lets ask the bot, by their user id on one connector's service. */
export const BotMemberSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string(),
    /** The connector the id belongs to, e.g. `slack`. Absent on entries saved before sources, which are all Slack; any string, so a newer source never voids the bot. */
    source: z.string().min(1).optional(),
    /** The service's workspace the id belongs to: a Linear workspace, or a Slack team. A Slack entry without one is in the bot's first Slack workspace. */
    workspaceId: z.string().min(1).optional(),
    /** The service's picture of them, as it gave it when they were added; Slack's only. */
    avatarUrl: optionalConnectorAvatarUrl,
    /** `app`: another Slack app's bot user; `role`: a Discord role; `group`: a Feishu/Lark group. Absent for a person; an unknown kind reads as absent, so a newer one never voids the bot. */
    kind: z.enum(['app', 'role', 'group']).optional().catch(undefined)
  })
)

/** A chat of the bot that a usage limit moved from one agent to the next; `to` is what ran on. */
export const BotLastFallbackSchema = lazyZodSchema(() =>
  z.object({
    from: z.enum(BOT_AGENTS),
    to: z.enum(BOT_AGENTS),
    at: z.number(),
    sessionId: z.string().min(1),
    // Set when the side ran a model or effort of its own; older hosts drop them.
    fromModel: z.string().min(1).max(512).optional().catch(undefined),
    fromEffort: z.string().min(1).max(64).optional().catch(undefined),
    toModel: z.string().min(1).max(512).optional().catch(undefined),
    toEffort: z.string().min(1).max(64).optional().catch(undefined)
  })
)

export const BOT_MAX_FALLBACK_HOLD_MOVES = 8

/** A chat a usage limit moved off the bot's agent, so a restart keeps it on the agent it moved to. */
export const BotFallbackHoldSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1),
    botAgent: BotAgentSchema,
    to: z.enum(BOT_AGENTS),
    /** The owner changed the bot's agent since, so the chat follows that agent again. */
    released: z.literal(true).optional().catch(undefined),
    /** Each move's send by the turn whose limit it continued, newest last, so a run on that turn
     *  still follows it after a restart. Older hosts drop it. */
    moves: z
      .array(
        z.object({
          turnItemId: z.string().min(1).max(256),
          clientMessageId: z.string().min(1).max(256)
        })
      )
      .max(BOT_MAX_FALLBACK_HOLD_MOVES)
      .optional()
      .catch(undefined)
  })
)

export const BotNotificationsSchema = lazyZodSchema(() =>
  z.object({
    needsPermission: z.boolean(),
    taskComplete: z.boolean(),
    couldNotFinish: z.boolean()
  })
)

/** The bot's own Slack app, once created; its install state is read from the cloud. */
export const BotSlackAppSchema = lazyZodSchema(() =>
  z.object({ appId: z.string().min(1), teamId: z.string().min(1) })
)

/** The Linear workspace the bot takes requests in, through Orca's one shared Linear app. */
export const BotLinearSchema = lazyZodSchema(() =>
  z.object({
    workspaceId: z.string().min(1),
    workspaceName: z.string(),
    /** linear.app/<urlKey>, which tells apart workspaces that share a name. */
    urlKey: z.string().optional()
  })
)

export const BOT_MAX_REMOVED_INSTALLATIONS = 100

/** The bot answers on GitHub, in every installation of Orca's one shared GitHub app the owner's link can see but the removed ones. */
export const BotGitHubSchema = lazyZodSchema(() =>
  z.object({
    removedInstallationIds: z.array(z.string().min(1)).max(BOT_MAX_REMOVED_INSTALLATIONS).optional()
  })
)

/** A Discord server connected through the shared Discord connector. */
export const BotDiscordServerSchema = lazyZodSchema(() =>
  z.object({
    guildId: z.string().regex(DISCORD_SNOWFLAKE_PATTERN),
    guildName: z.string()
  })
)

/** A local Telegram bot bound 1:1 to this Orca bot (contains zero secrets). */
export const BotTelegramBotSchema = lazyZodSchema(() =>
  z.object({
    telegramBotId: z.string().regex(TELEGRAM_NUMERIC_ID_PATTERN),
    botUsername: z.string().min(1),
    botName: z.string().optional(),
    ownerTelegramUserId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    ownerUsername: z.string().optional()
  })
)

/** A local Feishu/Lark Custom App bound 1:1 to this bot (contains zero secrets). */
export const BotLarkAppSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string().min(1),
    region: LarkRegionSchema,
    botName: z.string().optional(),
    tenantName: z.string().optional(),
    ownerOpenId: z.string().optional(),
    ownerName: z.string().optional()
  })
)

/** An account of a chat app that a plugin connects on this computer (contains zero secrets). */
const BotPluginAccountSchema = lazyZodSchema(() =>
  z.object({
    /** `pluginAccountId`. */
    id: z.string().min(1),
    pluginKey: z.string().min(1),
    /** The app's own name, also for when the plugin is gone. */
    appName: z.string().min(1),
    /** What the account is called there. */
    name: z.string().optional(),
    owner: z.object({ id: z.string().min(1), name: z.string().optional() }).optional()
  })
)

/** A Microsoft company the bot's own Teams app is in or being set up in, as the cloud last said. */
const BotTeamsCompanySchema = lazyZodSchema(() =>
  z.object({
    companyId: TeamsId,
    state: z.enum(BOT_TEAMS_STATES).catch('unknown'),
    /** When it got to this state, on the cloud's clock. */
    since: z.number().int().nonnegative().catch(0),
    /** What the company is called here. The cloud says it once, when somebody of the company signs in, and
     *  keeps it nowhere. */
    domain: TeamsCompanyDomain.optional().catch(undefined)
  })
)

/** The account a link was made under; absent on links made before owners were recorded. */
const createBotLinkOwner = () => ({ ownerUserId: z.string().min(1).optional() })

/** Workspaces one connector can hold for a bot. */
export const BOT_MAX_CONNECTOR_WORKSPACES = 8
/** At most 7 Discord servers fit in the 8-row cap because the discord.com DM row takes 1 slot. */
export const BOT_MAX_DISCORD_SERVERS = BOT_MAX_CONNECTOR_WORKSPACES - 1
export const BOT_MAX_SKILL_PROJECTS = 20
const BotSlackLinkSchema = lazyZodSchema(() => BotSlackAppSchema.extend(createBotLinkOwner()))
const BotLinearLinkSchema = lazyZodSchema(() => BotLinearSchema.extend(createBotLinkOwner()))
const BotDiscordLinkSchema = lazyZodSchema(() =>
  BotDiscordServerSchema.extend(createBotLinkOwner())
)
const BotTelegramLinkSchema = lazyZodSchema(() => BotTelegramBotSchema.extend(createBotLinkOwner()))
export const BotLarkLinkSchema = lazyZodSchema(() => BotLarkAppSchema.extend(createBotLinkOwner()))
const BotTeamsLinkSchema = lazyZodSchema(() => BotTeamsCompanySchema.extend(createBotLinkOwner()))

/** Its choices in order, as Settings offers them. */
export const BOT_ITEMS_STALE_CHOICES = [3, 5, 7, 14, 'never'] as const
export const BotItemsStaleSchema = lazyZodSchema(() =>
  z.union([z.literal(3), z.literal(5), z.literal(7), z.literal(14), z.literal('never')])
)
export type BotItemsStale = z.infer<typeof BotItemsStaleSchema>

/** A saved bot. Its lists take any length, since one over a limit would lose the list or the whole bot; the limits are on what users send.
 *  Not googleAccounts and projectSecretGrants: too long, they read as none, never as more than an owner could choose. */
export const BotSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: BotNameSchema,
    /** v1 bots live on this computer; SSH and WSL hosts come later. */
    hostId: z.literal(LOCAL_EXECUTION_HOST_ID),
    /** The home's name in ~/.orca/bots, reserved at create; never a path, so it cannot point outside. */
    folder: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    /** The bot's home folder workspace, in the hidden Bots project group. */
    folderWorkspaceId: z.string().min(1),
    agent: BotAgentSchema,
    avatar: z.string().nullable(),
    /** The mascot's tile color; absent or null, its own sky blue. Older hosts drop it. */
    avatarColor: BotAvatarColorSchema.nullable().optional().catch(undefined),
    /** What the mascot wears; absent or null, nothing. Kept as stored: one this version doesn't know draws
     *  as none (wornBotOutfit) but survives a save, for the version that added it. */
    avatarOutfit: BotStoredOutfitSchema.nullable().optional().catch(undefined),
    /** Mascot replaced by an automatic upload at the current revision. */
    generatedOverMascot: z.string().optional().catch(undefined),
    /** Bumped by every picture, color or outfit write, so a write can require that none landed since it was
     *  asked for (bots.avatar.upload `expectedAvatarRevision`). Absent is 0; older hosts drop it. */
    avatarRevision: z.number().int().nonnegative().optional().catch(undefined),
    /** Rotated when an explicit picture choice repairs a lost revision history. */
    avatarRevisionEpoch: z.uuid().optional().catch(undefined),
    paused: z.boolean(),
    /** Its confirmed delete is under way: it takes nothing new. `preparing`: nothing was deleted yet.
     *  `chats`: the confirmed ones, the only ones that go. `paused`: what it goes back to if it stays.
     *  Older hosts drop it. */
    deleting: z
      .object({
        phase: z.enum(['preparing', 'finishing']),
        chats: z.array(z.string()),
        paused: z.boolean()
      })
      .optional()
      .catch(undefined),
    /** An owner's override; absent, the bot's chats start like any native chat. */
    permissionMode: z.enum(AGENT_CHAT_PERMISSION_MODES).optional(),
    /** On Default, by Home chat or group seat: the mode Orca last gave it, at creation or from the
     *  Settings default, or `picked` once it was found on another mode, picked in that chat, which it
     *  keeps until a reset to Default. A Home with no entry takes the default once; a seat with no
     *  entry follows only if already on the default, else it is `picked`. Older hosts drop it. */
    homePermissionFollowed: z
      .record(z.string().min(1), z.enum(['picked', 'own', ...AGENT_CHAT_PERMISSION_MODES]))
      .optional()
      .catch(undefined),
    /** The owner's model and options for `agent`; absent on older bots and dropped by older hosts. */
    // A malformed value reads as unset rather than losing the whole bot.
    launch: BotLaunchSchema.optional().catch(undefined),
    /** A follower keeps its own setup for when it leaves the shared primary. */
    beforeSharedPrimary: z
      .object({ agent: BotAgentSchema, launch: BotLaunchSchema.optional() })
      .optional()
      .catch(undefined),
    launchRevision: z.number().int().nonnegative().optional().catch(undefined),
    notifications: BotNotificationsSchema,
    members: z.array(BotMemberSchema),
    shares: BotSharesSchema.optional().catch(undefined), // Orca accounts and invites; members: Slack/GitHub/Linear-only
    /** The first of slackApps, kept for readers that know one workspace (older Orcas, the phone). */
    slack: BotSlackLinkSchema.nullable(),
    /** Every Slack workspace the bot is in, first one first; absent on bots saved before several. */
    slackApps: z.array(BotSlackLinkSchema).optional(),
    /** The workspace whose approval of Orca its Slack setup waits for. Host-only; older hosts drop it. */
    slackPending: z.string().min(1).optional().catch(undefined),
    /** Workspaces it was removed from: an app not installed there is ignored. Host-only; older hosts drop it. */
    slackRemoved: z.array(z.string().min(1)).optional().catch(undefined),
    /** The first of linearWorkspaces, as `slack` is of slackApps. */
    linear: BotLinearLinkSchema.nullable().default(null),
    linearWorkspaces: z.array(BotLinearLinkSchema).optional(),
    github: BotGitHubSchema.extend({
      ...createBotLinkOwner(),
      removedInstallationIds: z.array(z.string().min(1)).optional()
    })
      .nullable()
      .default(null),
    /** Connected Discord servers; absent on older records, dropped cleanly if malformed. */
    discordServers: z.array(BotDiscordLinkSchema).optional().catch(undefined),
    /** Microsoft companies; absent on older records. Only the host writes them. An unreadable one is dropped alone. */
    teamsCompanies: salvagingArray(BotTeamsLinkSchema).optional().catch(undefined),
    /** Connected local Telegram bots; absent on older records, dropped cleanly if malformed. */
    telegramBots: z.array(BotTelegramLinkSchema).optional().catch(undefined),
    /** Connected local Feishu/Lark apps; absent on older records, dropped cleanly if malformed. */
    larkApps: z.array(BotLarkLinkSchema).optional().catch(undefined),
    /** Accounts connected through plugins; absent on older records. Only the host writes them. */
    pluginAccounts: salvagingArray(BotPluginAccountSchema).optional().catch(undefined),
    /** Whether a new Slack thread's chat posts the owner's Orca messages back to it; absent is on.
     *  Teammates' DMs and group DMs start off whatever this says. */
    slackMirror: z.boolean().optional().catch(undefined),
    /** The bot may use the Google accounts signed in on its host, for its owner's own requests. Absent is off. */
    google: z.boolean().optional(),
    /** The accounts it may use while `google` is on; absent is every account, now and later. A malformed
     *  list reads as none, never as every account. */
    googleAccounts: z.array(z.string().min(1).max(320)).max(100).optional().catch([]),
    /** Its sessions also take the host's MCP server list (and so its sign-ins); absent is off. Only
     *  bots.tools.setHostMcpServers sets it, never the bot itself. Older hosts drop it. */
    hostMcpServers: z.boolean().optional().catch(undefined),
    /** Projects (repo ids) whose skills the bot loads when a chat starts; absent is none. */
    skillProjects: z.array(z.string().min(1)).optional(),
    /** Optional bound Project id; absent keeps the bot as a standalone folder bot. Older hosts drop it. */
    projectId: z.string().min(1).max(256).optional().catch(undefined),
    /** A teammate chose `projectId`, so an edit of its secrets must name the project it was made under.
     *  Gone once the owner chooses one. Older hosts drop it. */
    projectByTeammate: z.literal(true).optional().catch(undefined),
    /** Explicit owner-approved subset of the bound Project's declared secret names this bot may use.
     *  Absent or malformed reads as none — never ambient inheritance. */
    projectSecretGrants: z.array(z.string().min(1).max(128)).max(100).optional().catch([]),
    /** Its place in the sidebar's Bots list, set by a drag; a bot without one follows the placed bots. */
    sidebarOrder: z.number().int().nonnegative().optional(),
    /** The bot's Chat, its one ongoing conversation; null until first opened. */
    chatSessionId: z.string().min(1).nullable().default(null),
    /** When chatSessionId became its Chat; its row line leaves out what finished before. Older hosts drop it. */
    chatStartedAt: z.number().optional().catch(undefined),
    /** The agent its Chat belongs to; an in-chat harness switch never changes it. Older hosts drop it. */
    chatAgent: BotAgentSchema.optional().catch(undefined),
    /** Which fallback list its chat follows on a usage limit; absent is `own` when it has
     *  `fallbackAgents` (saved before modes), else `shared`. Older hosts drop it. */
    fallbackMode: z.enum(BOT_FALLBACK_MODES).optional().catch(undefined),
    /** Its own ordered fallback agents, kept only in `own` mode. The primary agent is skipped when
     *  the chat moves, not refused here. */
    fallbackAgents: z.array(z.enum(BOT_AGENTS)).optional().catch(undefined),
    /** The own list with each entry's model and effort; counts only while its agents match
     *  `fallbackAgents`, which older hosts keep reading. Older hosts drop it. */
    fallbackEntries: SavedBotFallbackEntriesSchema.optional().catch(undefined),
    /** The last time a limit moved a chat of this bot to its next agent. Older hosts drop it. */
    lastFallback: BotLastFallbackSchema.optional().catch(undefined),
    /** Its chats a limit moved, newest last; each stays where it moved until the owner changes the
     *  bot's agent. Older hosts drop it. */
    fallbackHolds: salvagingArray(BotFallbackHoldSchema).optional().catch(undefined),
    /** Look around, once changed; absent is on with the defaults. Older hosts drop it. */
    // A malformed value reads as unset rather than losing the whole bot.
    lookAround: BotLookAroundSchema.optional().catch(undefined),
    /** Nightly Tidy-up of its memory, once turned off (by its owner, or after it kept failing);
     *  absent is on. Older hosts drop it. */
    tidyUp: BotTidyUpSchema.optional().catch(undefined),
    /** Days an untouched item waits before it moves to Stale, or never;
     *  absent is 5. Older hosts drop it. */
    itemsStale: BotItemsStaleSchema.optional().catch(undefined),
    /** Its own answers to how it works; absent follows the host's default (`botWorkChoices`).
     *  Older hosts drop them. */
    codeWork: BotCodeWorkSchema.optional().catch(undefined),
    questions: BotQuestionsSchema.optional().catch(undefined),
    /** Only in a host's answers, never saved: its default for both. An older host sends none. */
    workChoiceDefaults: BotWorkChoicesSchema.optional().catch(undefined),
    /** Only in a host's answers, never saved: whose it still is, while somebody else is signed in there and it
     *  rests. */
    belongsTo: z.string().max(1024).optional().catch(undefined),
    /** With `belongsTo` '': the tool it couldn't be signed out of yet. */
    waitsForTool: z.string().max(1024).optional().catch(undefined),
    /** Who had it before, on this computer or the one named, and until when, oldest first: what was typed there until then
     *  is theirs. `gh`: the login gh had there then, null for none and '' where it couldn't be read. Older hosts
     *  drop it. */
    pastOwners: z
      .array(
        z.object({
          accountId: z.string(),
          name: z.string(),
          until: z.number(),
          computer: z.string().optional(),
          gh: z.string().nullable().optional()
        })
      )
      .optional()
      .catch(undefined),
    /** The newest item event its owner has seen in its Items tab; absent is none. Older hosts drop it. */
    itemsSeen: z.number().int().nonnegative().optional().catch(undefined),
    /** Activity's clear of the bot's items through this event: a Needs you item with no newer event, the owner's
     *  included, stays cleared. Absent is none. Older hosts drop it. */
    itemsCleared: z.number().int().nonnegative().optional().catch(undefined),
    ...BotSharePeopleFields,
    /** Activity's read / clear / unread marks on its Needs you items, by item uid, shared by every device
     *  its owner uses. Older hosts drop it. */
    itemActivityMarks: botItemActivityMarksSchema().optional().catch(undefined),
    /** Set at create: the Chat runs first-run setup until SOUL.md is written. Older bots never have it. */
    firstRun: z.literal(true).optional(),
    remoteOfferKickoff: z.literal(true).optional().catch(undefined),
    /** New bots its owner created from this bot's bot-create cards, by card, so each card stays Created
     *  however the new bot is renamed, and can't create a second one. */
    acceptedOffers: z
      .array(z.object({ offerId: z.string().min(1), botId: z.string().min(1) }))
      .optional()
      .catch(undefined),
    /** What its owner answered on its offer cards, by card. */
    offerAnswers: z.array(BotOfferAnswerSchema).optional().catch(undefined),
    /** Workspaces on a paired computer its owner handed it: their store holds the link, so Activity
     *  asks that computer for their agents. An entry whose workspace moved elsewhere is dropped. */
    handedPairedWorkspaces: z
      .array(
        z.object({
          environmentId: z.string().min(1),
          worktreeId: z.string().min(1),
          /** When it was handed over: only a computer's answer asked after this can prove a move away. */
          at: z.number().optional()
        })
      )
      .optional()
      .catch(undefined),
    /** Its waits cancelled before they ended, newest last. */
    cancelledWaits: z.array(BotCancelledWaitSchema).optional().catch(undefined),
    /** The other app's bot it was made from, so importing that bot again offers this one. */
    importedFrom: BotImportedFromSchema.optional().catch(undefined),
    /** The shared link it was made from. */
    sharedFrom: BotSharedFromSchema.optional().catch(undefined),
    /** The built-in template it was made from. */
    templateId: z.string().max(64).optional().catch(undefined),
    createdAt: z.number(),
    updatedAt: z.number()
  })
)

export type BotMember = z.infer<typeof BotMemberSchema>
export type BotLastFallback = z.infer<typeof BotLastFallbackSchema>
export type BotFallbackHold = z.infer<typeof BotFallbackHoldSchema>
export type BotNotifications = z.infer<typeof BotNotificationsSchema>
export type BotSlackApp = z.infer<typeof BotSlackAppSchema>
export type BotLinear = z.infer<typeof BotLinearSchema>
export type BotDiscordServer = z.infer<typeof BotDiscordServerSchema>
export type BotLarkApp = z.infer<typeof BotLarkAppSchema>
export type Bot = z.infer<typeof BotSchema>
export type BotSlackLink = z.infer<typeof BotSlackLinkSchema>
export type BotLinearLink = z.infer<typeof BotLinearLinkSchema>
export type BotDiscordLink = z.infer<typeof BotDiscordLinkSchema>
export type BotTeamsLink = z.infer<typeof BotTeamsLinkSchema>
export type BotTelegramLink = z.infer<typeof BotTelegramLinkSchema>
export type BotLarkLink = z.infer<typeof BotLarkLinkSchema>
export type BotPluginAccount = z.infer<typeof BotPluginAccountSchema>
