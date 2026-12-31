// A group chat a bot proposes with `orca bot group create --offer`: a card in its chat. Nothing is
// created until the owner presses Create group; the card then reads Created, from the groups there are.
import * as z from 'zod'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../agent-session/journal/agent-session-journal-types'
import { BotNameSchema } from '../core/bot-record-schemas'
import type { BotCardSay } from '../../native-chat/bot-cards/bot-card-copy'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { sentenceStop } from '../../text/sentence-joining'
import type { BotGroup } from './bot-group-record-schema'

export const BOT_GROUP_OFFER_PRESENTATION = 'bot-group-offer'
export const BOT_GROUP_OFFER_MAX_MEMBERS = 32
export const BOT_GROUP_OFFER_PURPOSE_MAX_LENGTH = 300

export const BotGroupOfferSchema = lazyZodSchema(() =>
  z.object({
    /** The bot that proposed it. */
    botId: z.string().min(1),
    /** This card's own id: the group made from it records it, so a second press makes no second group. */
    offerId: z.string().min(1),
    name: BotNameSchema,
    /** The bots it would hold, named as they were when proposed; the first answers by default. */
    members: z
      .array(z.object({ botId: z.string().min(1), name: z.string().min(1) }))
      .min(1)
      .max(BOT_GROUP_OFFER_MAX_MEMBERS),
    /** One line: what the group is for. */
    purpose: z.string().trim().min(1).max(BOT_GROUP_OFFER_PURPOSE_MAX_LENGTH).optional(),
    offeredAt: z.number()
  })
)

export type BotGroupOffer = z.infer<typeof BotGroupOfferSchema>

/** `bots.groups.createOffer`: Orca reads each member's name itself, and puts the calling bot first. */
export const BotGroupOfferRequest = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1, "Run this from a bot's chat."),
    name: BotNameSchema,
    botIds: z
      .array(z.string().min(1))
      .min(1, 'Name at least one bot with --bot <name>, as `orca bot list` shows them.')
      .max(
        BOT_GROUP_OFFER_MAX_MEMBERS,
        `A group offer can have at most ${BOT_GROUP_OFFER_MAX_MEMBERS} bots.`
      ),
    purpose: z.string().trim().min(1).max(BOT_GROUP_OFFER_PURPOSE_MAX_LENGTH).optional(),
    /** The calling bot proposes the group without joining it. */
    withoutCaller: z.literal(true).optional()
  })
)

/** The line a client that can't draw the card shows instead. */
export function botGroupOfferText(offer: BotGroupOffer, botName: string): string {
  const members = offer.members.map((member) => member.name).join(', ')
  const purpose = offer.purpose ? ` ${offer.purpose}${sentenceStop(offer.purpose)}` : ''
  return `${botName} suggests a group chat, ${offer.name}, with ${members}.${purpose} Create it from the card in Orca on your computer.`
}

export function botGroupOfferBody(
  offer: BotGroupOffer,
  botName: string
): AgentJournalPlainStatusItem & { botGroupOffer: BotGroupOffer } {
  return {
    kind: 'status',
    text: botGroupOfferText(offer, botName),
    presentation: BOT_GROUP_OFFER_PRESENTATION,
    botGroupOffer: offer
  }
}

/** The offer on a journal item, or null when it carries none or one this build can't read. */
export function botGroupOfferOf(body: AgentJournalItemBody): BotGroupOffer | null {
  if (!('botGroupOffer' in body)) {
    return null
  }
  const parsed = BotGroupOfferSchema.safeParse(body.botGroupOffer)
  return parsed.success ? parsed.data : null
}

/** The group made from this card, while it is there. A deleted group leaves the card open again. */
export function botGroupOfferCreated<Group extends Pick<BotGroup, 'fromOfferId'>>(
  offer: Pick<BotGroupOffer, 'offerId'>,
  groups: readonly Group[]
): Group | null {
  return groups.find((group) => group.fromOfferId === offer.offerId) ?? null
}

export const BOT_GROUP_OFFER_COPY = {
  heading: 'New group',
  created: 'Created',
  create: 'Create group',
  open: 'Open',
  openGroup: 'Open {{name}}',
  members: 'With {{names}}',
  memberGone: '{{name}} is gone, so this group can’t be created.',
  membersGone: '{{names}} are gone, so this group can’t be created.',
  desktopOnly: 'Create this group from Orca on the computer where these bots live.',
  generationLookupFailed: "Couldn't check whether this group offer is up to date.",
  retry: 'Retry'
} as const

export type BotGroupOfferSay = BotCardSay<keyof typeof BOT_GROUP_OFFER_COPY>

export type BotGroupOfferView = {
  createdGroupId: string | null
  title: string
  /** Who would be in it, by their names now. */
  members: string
  purpose: string | null
  /** While open: a member that was deleted since, which blocks Create. */
  blocked: string | null
}

export function botGroupOfferView(
  offer: BotGroupOffer,
  created: Pick<BotGroup, 'id' | 'name'> | null,
  /** The bots there are now, on the proposing bot's computer. */
  bots: readonly { id: string; name: string }[],
  say: BotGroupOfferSay
): BotGroupOfferView {
  const nameNow = (member: BotGroupOffer['members'][number]) =>
    bots.find((bot) => bot.id === member.botId)?.name
  const gone = created ? [] : offer.members.filter((member) => !nameNow(member))
  const blocked =
    gone.length === 1
      ? say('memberGone', { name: gone[0].name })
      : gone.length > 1
        ? say('membersGone', { names: gone.map((member) => member.name).join(', ') })
        : null
  return {
    createdGroupId: created?.id ?? null,
    title: created?.name ?? offer.name,
    members: say('members', {
      names: offer.members.map((member) => nameNow(member) ?? member.name).join(', ')
    }),
    purpose: offer.purpose ?? null,
    blocked
  }
}
