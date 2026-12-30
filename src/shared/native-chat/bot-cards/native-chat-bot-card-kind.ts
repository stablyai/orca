// The one table of bot chat cards. Status-line fields, message fields and chat directives each map
// to a kind here, and every kind records whether the phone draws it or shows the host's line, so a
// new card can't reach one platform silently.
import { parseNativeChatWebhookDirectiveLine } from '../visuals/native-chat-visual-directive'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  BotCreateOfferSchema,
  type BotCreateOfferRecord
} from '../../bots/create/bot-proposal'
import { botSentFilesOf } from '../../bots/connectors/bot-sent-files'
import {
  BOT_AGENT_SET_OFFER_FRAME_KIND,
  BotAgentSetOfferSchema,
  type BotAgentSetOfferRecord
} from '../../bots/bot-agent-set-offer'
import type { NativeChatTextBlock } from '../native-chat-types'
import type {
  NativeChatBotCardFieldValues,
  NativeChatBotCardFields,
  NativeChatBotMessageCardFieldValues,
  NativeChatBotMessageCardFields
} from './native-chat-bot-card-fields'

type CardField = keyof NativeChatBotCardFieldValues
type MessageCardField = keyof NativeChatBotMessageCardFieldValues
export type NativeChatBotCardBlock = NativeChatBotCardFields &
  Partial<Pick<NativeChatTextBlock, 'providerFrame' | 'text'>>

function readCreateOffer(block: NativeChatBotCardBlock): BotCreateOfferRecord | undefined {
  const frame = block.providerFrame
  if (frame?.provider !== 'orca' || frame.kind !== BOT_CREATE_OFFER_DESTINATION_FRAME_KIND) {
    return block.botCreateOffer
  }
  try {
    const { head, truncated } = frame.payload
    const offer = truncated ? undefined : BotCreateOfferSchema.safeParse(JSON.parse(head)).data
    return offer?.proposal.destination ? offer : undefined
  } catch {
    return undefined
  }
}

function readAgentSetOffer(block: NativeChatBotCardBlock): BotAgentSetOfferRecord | undefined {
  const frame = block.providerFrame
  if (frame?.provider !== 'orca' || frame.kind !== BOT_AGENT_SET_OFFER_FRAME_KIND) {
    return undefined
  }
  try {
    const { head, truncated } = frame.payload
    return truncated ? undefined : BotAgentSetOfferSchema.safeParse(JSON.parse(head)).data
  } catch {
    return undefined
  }
}

/** Each status-line card field's reader and kind, in reading order. */
const STATUS_LINE_CARDS = {
  botMemoryUpdated: (block: NativeChatBotCardFields) =>
    block.botMemoryUpdated
      ? ({ kind: 'memoryUpdated', value: block.botMemoryUpdated } as const)
      : null,
  connectorOffer: (block: NativeChatBotCardFields) =>
    block.connectorOffer
      ? ({ kind: 'connectorOffer', value: block.connectorOffer } as const)
      : null,
  botImportPlan: (block: NativeChatBotCardFields) =>
    block.botImportPlan ? ({ kind: 'importPlan', value: block.botImportPlan } as const) : null,
  botImportDone: (block: NativeChatBotCardFields) =>
    block.botImportDone ? ({ kind: 'importDone', value: block.botImportDone } as const) : null,
  botRequest: (block: NativeChatBotCardFields) =>
    block.botRequest ? ({ kind: 'botRequest', value: block.botRequest } as const) : null,
  sentSessionRequest: (block: NativeChatBotCardFields) =>
    block.sentSessionRequest
      ? ({ kind: 'sentSessionRequest', value: block.sentSessionRequest } as const)
      : null,
  googleSetup: (block: NativeChatBotCardFields) =>
    block.googleSetup ? ({ kind: 'googleSetup', value: block.googleSetup } as const) : null,
  composioSetup: (block: NativeChatBotCardFields) =>
    block.composioSetup ? ({ kind: 'composioSetup', value: block.composioSetup } as const) : null,
  botCreateOffer: (block: NativeChatBotCardBlock) => {
    const value = readCreateOffer(block)
    return value ? ({ kind: 'createOffer', value } as const) : null
  },
  sentFilesFrame: (block: NativeChatBotCardBlock) => {
    const value = botSentFilesOf(block)
    return value ? ({ kind: 'sentFiles', value } as const) : null
  }
} satisfies {
  [F in CardField]: (block: NativeChatBotCardFields) => {
    kind: string
    value: NativeChatBotCardFieldValues[F]
  } | null
} & { sentFilesFrame: (block: NativeChatBotCardBlock) => object | null }

/** Cards carried exclusively in `providerFrame` without a top-level journal field. */
const FRAME_STATUS_CARDS = {
  agentSetOffer: (block: NativeChatBotCardBlock) => {
    const value = readAgentSetOffer(block)
    return value ? ({ kind: 'agentSetOffer', value } as const) : null
  }
}

/** Each message card field's reader and kind. */
const MESSAGE_CARDS = {
  toolAdded: (message: NativeChatBotMessageCardFields) =>
    message.toolAdded ? ({ kind: 'toolAdded', value: message.toolAdded } as const) : null
} satisfies {
  [F in MessageCardField]: (message: NativeChatBotMessageCardFields) => {
    kind: string
    value: NativeChatBotMessageCardFieldValues[F]
  } | null
}

/** Each card a whole line of an agent's reply names, by the directive that names it. */
const DIRECTIVE_CARDS = {
  webhook: (line: string) => {
    const value = parseNativeChatWebhookDirectiveLine(line)
    return value ? ({ kind: 'webhook', value } as const) : null
  }
} satisfies Record<string, (line: string) => { kind: string; value: object } | null>

type CardOf<Readers extends Record<string, (input: never) => object | null>> = NonNullable<
  ReturnType<Readers[keyof Readers]>
>

/** A card a status line carries. */
export type NativeChatBlockBotCard =
  | CardOf<typeof STATUS_LINE_CARDS>
  | CardOf<typeof FRAME_STATUS_CARDS>
export type NativeChatBlockBotCardKind = NativeChatBlockBotCard['kind']
/** A card a whole message is drawn as. */
export type NativeChatMessageBotCard = CardOf<typeof MESSAGE_CARDS>
/** A card a line of an agent's reply names. */
export type NativeChatDirectiveBotCard = CardOf<typeof DIRECTIVE_CARDS>

type AnyBotCard = NativeChatBlockBotCard | NativeChatMessageBotCard | NativeChatDirectiveBotCard

/** Every bot card kind, from the three tables above. */
export type NativeChatBotCardKind = AnyBotCard['kind']

export type NativeChatBotCardValues = { [C in AnyBotCard as C['kind']]: C['value'] }

function firstCard<Input, Card>(
  readers: Record<string, (input: Input) => Card | null>,
  input: Input
): Card | null {
  for (const read of Object.values(readers)) {
    const card = read(input)
    if (card) {
      return card
    }
  }
  return null
}

/** Every card a status line carries, in reading order. Each client picks the kinds it draws. */
export function nativeChatBotCardsOf(block: NativeChatBotCardBlock): NativeChatBlockBotCard[] {
  const cards: NativeChatBlockBotCard[] = []
  for (const read of [...Object.values(STATUS_LINE_CARDS), ...Object.values(FRAME_STATUS_CARDS)]) {
    const card = read(block)
    if (card) {
      cards.push(card)
    }
  }
  return cards
}

/** The first card a status line carries, in reading order; the one the desktop draws. */
export function nativeChatBotCardOf(block: NativeChatBotCardBlock): NativeChatBlockBotCard | null {
  return nativeChatBotCardsOf(block)[0] ?? null
}

/** The card a whole message is drawn as, or null. The only reader of the message card fields. */
export function nativeChatBotMessageCardOf(
  message: NativeChatBotMessageCardFields
): NativeChatMessageBotCard | null {
  return firstCard<NativeChatBotMessageCardFields, NativeChatMessageBotCard>(MESSAGE_CARDS, message)
}

/** The card a whole reply line names, or null. */
export function nativeChatBotDirectiveCardOf(line: string): NativeChatDirectiveBotCard | null {
  return firstCard<string, NativeChatDirectiveBotCard>(DIRECTIVE_CARDS, line)
}

/** The phone's renderer map: a kind without a renderer fails the typecheck; one returning null shows the host's line. */
export type NativeChatPhoneBotCardRenderers<Render, Context> = {
  [K in NativeChatBotCardKind]: (card: NativeChatBotCardValues[K], context: Context) => Render
}
