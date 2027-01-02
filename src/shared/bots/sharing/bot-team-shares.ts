// The Orca accounts and invited emails a bot is shared with (Bot.shares). The host owns the list and
// publishes it in its hello; Orca Cloud mirrors it, resolves invites and relays teammates' accepts.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AGENT_PERMISSION_CHOICES } from '../../agent-launch/permissions/tui-agent-permission-choice'
import { BotAgentSchema } from '../core/bot-agents'
import {
  BOT_SHARE_LEVELS,
  BotShareViewerRoleFields,
  botShareOwnLevel,
  isTeamShareId,
  type BotShareLevel,
  type BotTeam
} from './bot-share-role'
import { isPlainRecord } from '../../validation/plain-record'

/** One bot's hello lists at most this many, as the connector contract's maxBotShares caps them. */
export const BOT_MAX_SHARES = 50
const MAX_SHARE_EMAIL_LENGTH = 254

/** An email as a share stores and compares it, as the contract's normalizeShareEmail does. */
export function normalizeShareEmail(email: string): string {
  return email.trim().toLowerCase()
}

// URL-safe, as the contract's ShareIdSchema: the id goes in cloud paths.
export const BotShareIdSchema = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
export const BotShareEmailSchema = lazyZodSchema(() =>
  z
    .email()
    .max(MAX_SHARE_EMAIL_LENGTH)
    .refine((email) => email === normalizeShareEmail(email))
)

/** Read through `botShareOwnLevel`. A row with one this Orca doesn't know is not read: it gives nothing. */
const BotShareLevelField = lazyZodSchema(() => z.enum(BOT_SHARE_LEVELS).optional())

/** The Admin who added them or last asked them again, as they were called then; absent for the owner. */
const AddedByField = lazyZodSchema(() =>
  z
    .object({ name: z.string().min(1), email: z.string() })
    .optional()
    .catch(undefined)
)

/** On somebody saved without a level: the owner has seen the card about levels. */
const OwnerSawLevelsField = lazyZodSchema(() => z.literal(true).optional().catch(undefined))

/** Its person isn't on a team of the owner that only shares bots with its members. Worked out as the list
 *  is sent to a window (`withShareOutside`), and never saved. */
const OutsideField = lazyZodSchema(() => z.literal(true).optional().catch(undefined))

// shareId is minted on Add and kept when the invite resolves, so the cloud's row and a teammate's
// accept name the same share throughout.
const BotShareRowSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('account'),
      shareId: BotShareIdSchema,
      accountId: z.string().min(1).max(128),
      name: z.string().min(1).optional(),
      email: BotShareEmailSchema,
      level: BotShareLevelField,
      addedAt: z.number(),
      addedBy: AddedByField,
      ownerSawLevels: OwnerSawLevelsField,
      /** On one saved without a level: they saw their card, or took the bot only after levels came. */
      personLevels: lazyZodSchema(() =>
        z.enum(['seen', 'joinedSince']).optional().catch(undefined)
      ),
      outside: OutsideField,
      /** It became an account's before its invite email went out, so Resend may still send it; an
       *  older host's entry never says. */
      unemailed: z.literal(true).optional().catch(undefined),
      /** When the teammate accepted it (a device of theirs asked to reach the bot); absent until then. */
      acceptedAt: z.number().optional(),
      /** When the teammate declined it: it stays listed for the owner, as declined, never offered again. */
      declinedAt: z.number().optional(),
      /** The teammate's Home Chat with the agent; absent until they first open it. */
      homeSessionId: z.string().min(1).optional(),
      /** As Bot.chatStartedAt; an older host moving homeSessionId alone leaves it earlier, never later. */
      homeStartedAt: z.number().optional().catch(undefined),
      /** As Bot.chatAgent; counts only while sessionId is homeSessionId, which older hosts move alone. */
      homeAgent: z
        .object({ sessionId: z.string().min(1), agent: BotAgentSchema })
        .optional()
        .catch(undefined)
    }),
    z.object({
      kind: z.literal('invite'),
      shareId: BotShareIdSchema,
      email: BotShareEmailSchema,
      level: BotShareLevelField,
      addedAt: z.number(),
      addedBy: AddedByField,
      ownerSawLevels: OwnerSawLevelsField,
      outside: OutsideField,
      /** When its invite email last went out; absent while none has (its hourly limit, signed out). */
      emailedAt: z.number().optional()
    })
  ])
)
export type BotShare = z.infer<typeof BotShareRowSchema>

/** How a Member's row is saved: an older Orca would read `level` past and give them everything, and a
 *  kind it doesn't know gives nothing. */
const MEMBER_KINDS = { account: 'member', invite: 'member-invite' } as const

/** The row as `BotShareSchema` reads it back. */
export function savedBotShare(share: BotShare): Record<string, unknown> {
  if (share.level === undefined || share.level === 'admin') {
    return share
  }
  const { level: _level, ...row } = share
  return { ...row, kind: MEMBER_KINDS[share.kind] }
}

/** A saved row with a Member's kind as the kind and level it stands for. */
function botShareRowOf(saved: unknown): unknown {
  const kind =
    isPlainRecord(saved) &&
    (['account', 'invite'] as const).find((known) => MEMBER_KINDS[known] === saved.kind)
  return kind ? { ...saved, kind, level: 'member' } : saved
}

export const BotShareSchema = lazyZodSchema(() => z.preprocess(botShareRowOf, BotShareRowSchema))

/** A person's Activity read / clear / unread marks on a bot's Needs you items, by item uid. */
export function botItemActivityMarksSchema() {
  return z.record(
    z.string().min(1),
    z
      .object({
        seen: z.number().int().positive().optional(),
        cleared: z.number().int().positive().optional(),
        unread: z.number().int().positive().optional()
      })
      .strict()
  )
}

/** A bot's fields for its people beyond the owner. Older hosts drop both. */
export const BotSharePeopleFields = {
  /** Each teammate's own `itemsSeen`, by Orca account. */
  itemsSeenBy: lazyZodSchema(() =>
    z.record(z.string(), z.number().int().nonnegative()).optional().catch(undefined)
  ),
  /** Each teammate's own `itemsCleared`, by Orca account. */
  itemsClearedBy: lazyZodSchema(() =>
    z.record(z.string(), z.number().int().nonnegative()).optional().catch(undefined)
  ),
  /** Each teammate's own `itemActivityMarks`, by Orca account. */
  itemActivityMarksBy: lazyZodSchema(() =>
    z.record(z.string(), botItemActivityMarksSchema()).optional().catch(undefined)
  ),
  /** On a teammate's copy only: who is looking, the owner's name (null signed out) and the usable
   *  teammates, as its host names them for the Items filter and the People tab. Absent on the
   *  owner's own. */
  shareViewer: lazyZodSchema(() =>
    z
      .object({
        accountId: z.string(),
        ...BotShareViewerRoleFields,
        /** With full access: the permission the owner's new chats start with, as their Settings has it. */
        agentPermission: z
          .object({
            default: z.enum(AGENT_PERMISSION_CHOICES),
            overrides: z.record(z.string(), z.enum(AGENT_PERMISSION_CHOICES).optional())
          })
          .optional()
          .catch(undefined),
        /** Everybody it is shared with; with full access, whose Members they add and remove. */
        people: lazyZodSchema(() => BotSharesSchema.optional().catch(undefined)),
        ownerName: z
          .string()
          .nullable()
          .transform((value) => value?.trim() || null),
        /** The owner's Home Chat, once opened, so a view of his workspace knows its Home tab. */
        ownerHomeSessionId: z.string().optional(),
        /** When that Home began (Bot.chatStartedAt); older hosts drop it. */
        ownerHomeStartedAt: z.number().optional().catch(undefined),
        teammates: z.array(
          z.object({
            accountId: z.string(),
            name: z.string().transform((value) => value.trim()),
            /** They accepted, so their workspace opens; older hosts drop it. */
            joined: z.literal(true).optional(),
            /** Their Home Chat, once opened, so a view of their workspace knows its Home tab. */
            homeSessionId: z.string().optional(),
            /** When that Home began; older hosts drop it. */
            homeStartedAt: z.number().optional().catch(undefined)
          })
        )
      })
      .optional()
      .catch(undefined)
  )
}
export type BotAccountShare = Extract<BotShare, { kind: 'account' }>

/** Read entry by entry, so one a newer Orca wrote (or a bad one) is dropped, never the whole list. */
export const BotSharesSchema = lazyZodSchema(() =>
  z
    .array(z.unknown())
    .transform((entries) =>
      entries
        .flatMap((entry) => BotShareSchema.safeParse(entry).data ?? [])
        .slice(0, BOT_MAX_SHARES)
    )
)

export const BOT_SHARES_FULL = `An agent can be shared with up to ${BOT_MAX_SHARES} people.`

/** The list with an invite for each email not on it yet; throws BOT_SHARES_FULL past the cap. */
export function withBotShareInvites(
  shares: readonly BotShare[],
  emails: readonly string[],
  mint: () => Pick<BotShare, 'shareId' | 'addedAt' | 'level' | 'addedBy'>
): BotShare[] {
  const next = [...shares]
  for (const email of emails.map(normalizeShareEmail)) {
    // One through the team alone doesn't count: whose address it is now shows once the invite resolves.
    if (next.some((share) => share.email === email && botShareOwnLevel(share))) {
      continue
    }
    if (next.length >= BOT_MAX_SHARES) {
      throw new Error(BOT_SHARES_FULL)
    }
    next.push({ kind: 'invite', email, ...mint() })
  }
  return next
}

/** The bot with each person's level as `before` has it; who is on the list stays as it is now. */
export function withShareLevelsOf<T extends { shares?: BotShare[] }>(
  bot: T,
  before: { shares?: readonly BotShare[] }
): T {
  const shares = bot.shares?.map((share) => {
    const had = before.shares?.find((entry) => entry.shareId === share.shareId)
    return had && had.level !== share.level ? { ...share, level: had.level } : share
  })
  return shares ? { ...bot, shares } : bot
}

/** The list with that share at `level`: theirs from now on, also where it stood on the team alone. */
export function withBotShareLevel(
  shares: readonly BotShare[],
  shareId: string,
  level: BotShareLevel
): BotShare[] {
  return shares.map((share) =>
    share.shareId === shareId && botShareOwnLevel(share) !== level ? { ...share, level } : share
  )
}

/** Somebody who had the bot, or was asked, before there were levels: everybody since is saved with one. */
export const isFromBeforeLevels = (share: BotShare): boolean =>
  share.level === undefined && !isTeamShareId(share.shareId)

/** What the owner knows of levels by this list: nothing yet, or they have seen the card about them;
 *  absent where it is about nobody. */
function botLevelsNews(shares: readonly BotShare[] = []): 'new' | 'seen' | undefined {
  if (shares.some((share) => share.ownerSawLevels)) {
    return 'seen'
  }
  return shares.some(
    (share) => isFromBeforeLevels(share) && (share.kind === 'invite' || botShareUsable(share))
  )
    ? 'new'
    : undefined
}

/** The same for one person the bot is shared with. */
export function personLevelsNews(share: BotAccountShare | undefined): 'new' | 'seen' | undefined {
  if (!share || !isFromBeforeLevels(share) || share.personLevels === 'joinedSince') {
    return undefined
  }
  return share.personLevels ?? 'new'
}

/** What the viewer of a listed bot knows of levels, as its owner or as somebody it is shared with. */
export const viewerLevelsNews = (bot: {
  shares?: readonly BotShare[]
  shareViewer?: { levelsNews?: 'new' | 'seen' }
}): 'new' | 'seen' | undefined =>
  bot.shareViewer ? bot.shareViewer.levelsNews : botLevelsNews(bot.shares)

/** The list once its owner, or the person of `accountId`, has seen the card about levels. */
export const withBotLevelsSeen = (shares: readonly BotShare[], accountId?: string): BotShare[] =>
  shares.map((share) =>
    !isFromBeforeLevels(share)
      ? share
      : accountId === undefined
        ? { ...share, ownerSawLevels: true }
        : share.kind === 'account' && share.accountId === accountId
          ? { ...share, personLevels: 'seen' }
          : share
  )

/** Whether its invite email is still to go out, as far as the list tells. */
export function botShareUnemailed(share: BotShare): boolean {
  return share.kind === 'invite' ? share.emailedAt === undefined : share.unemailed === true
}

/** The list with those shares marked emailed at `at`; one an account's by now only stops owing it. */
export function withBotSharesEmailed(
  shares: readonly BotShare[],
  shareIds: ReadonlySet<string>,
  at: number
): BotShare[] {
  return shares.map((share) => {
    if (!shareIds.has(share.shareId)) {
      return share
    }
    return share.kind === 'invite'
      ? { ...share, emailedAt: at }
      : { ...share, unemailed: undefined }
  })
}

/**
 * An invite signed in as an Orca account, applied to the list as the host has it now: null when
 * the share is gone or no longer that email's (removed while the cloud resolved it). An account
 * already on the list by hand keeps its own share, and the invite goes; an Admin's invite to a Member
 * also leaves one from the team as it is, answered or not. A repeat for the account share, by
 * its account, gives it the name it carries. The same list back: nothing to write.
 */
export function withBotShareResolved(
  shares: readonly BotShare[],
  resolved: { shareId: string; email: string; accountId: string; name?: string },
  team?: BotTeam
): readonly BotShare[] | null {
  const share = shares.find((entry) => entry.shareId === resolved.shareId)
  // A repeat names a share resolved before the cloud sent names. Matched by account, not email:
  // the teammate's sign-in email may have changed since they accepted.
  if (share?.kind === 'account') {
    return share.accountId === resolved.accountId ? withBotShareNamed(shares, resolved) : null
  }
  if (!share || share.email !== normalizeShareEmail(resolved.email)) {
    return null
  }
  const theirs = shares.find(
    (entry): entry is BotAccountShare =>
      entry.kind === 'account' && entry.accountId === resolved.accountId
  )
  const membersByAdmin = share.addedBy !== undefined && botShareOwnLevel(share) === 'member'
  // Without an address the team can't offer them the bot.
  const offered = team?.people.some(
    ({ accountId, email }) => accountId === resolved.accountId && email
  )
  if (!theirs && membersByAdmin && offered) {
    return shares.filter((entry) => entry !== share)
  }
  if (theirs && (botShareOwnLevel(theirs) || membersByAdmin)) {
    // Asked twice by the owner: the higher level counts. One who declined is asked again at the level shown.
    const kept =
      theirs.declinedAt === undefined &&
      botShareOwnLevel(share) === 'admin' &&
      botShareOwnLevel(theirs) === 'member'
        ? { ...theirs, level: 'admin' as const }
        : theirs
    return shares.flatMap((entry) => (entry === share ? [] : entry === theirs ? kept : entry))
  }
  const account: BotAccountShare = {
    kind: 'account',
    shareId: share.shareId,
    accountId: resolved.accountId,
    ...(resolved.name ? { name: resolved.name } : {}),
    email: share.email,
    ...(share.level ? { level: share.level } : {}),
    addedAt: share.addedAt,
    ...(share.addedBy ? { addedBy: share.addedBy } : {}),
    ...(share.ownerSawLevels ? { ownerSawLevels: true } : {}),
    ...(botShareUnemailed(share) ? { unemailed: true } : {}),
    ...(theirs?.homeSessionId
      ? {
          homeSessionId: theirs.homeSessionId,
          homeStartedAt: theirs.homeStartedAt,
          homeAgent: theirs.homeAgent
        }
      : {})
  }
  // The one they had through the team ends, all but their Home chat: they answer this one anew.
  return shares.flatMap((entry) => (entry === share ? account : entry === theirs ? [] : entry))
}

/** The list with that account's share named `name`; the same list when it has no name to give or
 *  already has it, so a repeat never writes and a missing name never clears one. */
function withBotShareNamed(
  shares: readonly BotShare[],
  named: { shareId: string; accountId: string; name?: string }
): readonly BotShare[] {
  const share = shares.find((entry) => entry.shareId === named.shareId)
  if (
    !named.name ||
    share?.kind !== 'account' ||
    share.accountId !== named.accountId ||
    share.name === named.name
  ) {
    return shares
  }
  return shares.map((entry) => (entry === share ? { ...share, name: named.name } : entry))
}

/** A share's teammate answer, as the owner's list and the teammate's computer each keep it. */
export type BotShareAnswered = { declinedAt?: number; outside?: true }

/** Absent accountId: only invited, so the address decides. */
export type BotSharePerson = { accountId?: string; email?: string }

let outsideNow: ((person: BotSharePerson) => boolean | undefined) | null = null

/** Set where the owner's bots run (TeamOnlyRule). */
export function setBotShareOutside(ask: typeof outsideNow): void {
  outsideNow = ask
}

/** Whether a team rule keeps the owner's bots from this person; undefined while that isn't known. */
export function botShareOutside({ accountId, email }: BotSharePerson): boolean | undefined {
  // A teammate's own copy of a share names nobody.
  return outsideNow && (accountId ?? email) !== undefined ? outsideNow({ accountId, email }) : false
}

/** The share as a window shows it. */
export function withShareOutside(share: BotShare): BotShare {
  return botShareOutside(share) ? { ...share, outside: true } : share
}

/** Whether a share grants anything. A declined one never does, nor one of somebody outside the team:
 *  no access or offer on the owner's host, no keys or pairing on the teammate's computer. */
export function botShareUsable(share: BotShareAnswered & BotSharePerson): boolean {
  return share.declinedAt === undefined && !share.outside && botShareOutside(share) !== true
}

/** Whether its teammate accepted it: an open invitation is usable, but nobody joined by it yet. */
export function botShareJoined(
  share: BotShareAnswered & BotSharePerson & { acceptedAt?: number }
): boolean {
  return share.acceptedAt !== undefined && botShareUsable(share)
}

/** The share an accept names, while it is still that account's and usable. */
export function botAccountShare(
  shares: readonly BotShare[] | undefined,
  shareId: string,
  accountId: string
): BotAccountShare | null {
  const share = shares?.find((entry) => entry.shareId === shareId)
  return share?.kind === 'account' && share.accountId === accountId && botShareUsable(share)
    ? share
    : null
}

export type BotShareAnswer = { shareId: string; accountId: string; answer: 'accepted' | 'declined' }

/** The list with that account's share marked accepted or declined at `at`; a decline takes an older yes
 *  back. The same list once it is accepted or declined already, or the share isn't that account's (removed, or shared again under a new id). */
export function withBotShareAnswer(
  shares: readonly BotShare[],
  answer: BotShareAnswer,
  at: number
): readonly BotShare[] {
  const share = botAccountShare(shares, answer.shareId, answer.accountId)
  const field = answer.answer === 'accepted' ? 'acceptedAt' : 'declinedAt'
  if (!share || (share.acceptedAt !== undefined && field === 'acceptedAt')) {
    return shares
  }
  const { acceptedAt: _older, ...asked } = share
  // Who takes the bot only now lost nothing: the invite's window says what they see.
  const known = answer.answer === 'accepted' && isFromBeforeLevels(share)
  const answered: BotShare = {
    ...asked,
    [field]: at,
    ...(known ? { personLevels: 'joinedSince' } : {})
  }
  return shares.map((entry) => (entry === share ? answered : entry))
}

/** The list with each account share whose teammate already reaches the bot marked accepted: shares
 *  accepted before the owner's list kept it. */
export function withBotSharesReached(
  shares: readonly BotShare[],
  reachedAccounts: ReadonlySet<string>,
  at: number
): readonly BotShare[] {
  const unmarked = (share: BotShare) =>
    share.kind === 'account' &&
    share.acceptedAt === undefined &&
    share.declinedAt === undefined &&
    reachedAccounts.has(share.accountId)
  return shares.some(unmarked)
    ? shares.map((share) => (unmarked(share) ? { ...share, acceptedAt: at } : share))
    : shares
}

/** A declined share offered again: the same person under a new share id, so the teammate is asked
 *  afresh; the declined id is never offered again. */
export function withBotShareRenewed(
  shares: readonly BotShare[],
  shareId: string,
  mint: () => Pick<BotShare, 'shareId' | 'addedAt' | 'addedBy'>
): readonly BotShare[] {
  return shares.map((share) => {
    if (share.shareId !== shareId || share.kind !== 'account' || share.declinedAt === undefined) {
      return share
    }
    const { acceptedAt: _accepted, declinedAt: _declined, unemailed: _owed, ...rest } = share
    // Asked since there are levels, so saved with theirs, as an older Orca has to read it.
    const level = botShareOwnLevel(share) === 'member' ? { level: 'member' as const } : {}
    return { ...rest, ...level, ...mint() }
  })
}
