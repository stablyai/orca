// Mirror of cloud/packages/connector-contract/src/item-ask-messages.ts for the machine side.
// Copies, not imports: the CLI compiles src/shared with rootDir src, so it can't reach cloud files.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const CONNECTOR_ITEM_ASK_LIMITS = {
  maxQuestions: 5,
  maxOptions: 8,
  maxPromptChars: 500,
  maxOptionLabelChars: 150,
  maxOptionDetailChars: 500,
  maxTextChars: 8_000,
  maxTitleChars: 200,
  maxItemNumber: 2_147_483_647,
  maxIdChars: 128
} as const

const L = CONNECTOR_ITEM_ASK_LIMITS
const OpaqueId = lazyZodSchema(() => z.string().min(1).max(L.maxIdChars))
const PositiveInt = lazyZodSchema(() => z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
const DisplayName = lazyZodSchema(() => z.string().min(1).max(200))

function distinct<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length
}

export const ConnectorItemAskConversation = lazyZodSchema(() =>
  z.object({
    source: z.literal('slack'),
    externalId: OpaqueId
  })
)
export type ConnectorItemAskConversation = z.infer<typeof ConnectorItemAskConversation>

export const ConnectorItemAskOption = lazyZodSchema(() =>
  z.object({
    label: z.string().trim().min(1).max(L.maxOptionLabelChars),
    detail: z.string().trim().min(1).max(L.maxOptionDetailChars).optional(),
    rawLabelLength: z.number().int().min(1).max(L.maxOptionLabelChars).optional()
  })
)
export type ConnectorItemAskOption = z.infer<typeof ConnectorItemAskOption>

export const ConnectorItemAskQuestion = lazyZodSchema(() =>
  z
    .object({
      prompt: z.string().trim().min(1).max(L.maxPromptChars),
      headLength: z.number().int().nonnegative().max(L.maxPromptChars).optional(),
      options: z.array(ConnectorItemAskOption).max(L.maxOptions),
      recommended: z.number().int().min(0).optional(),
      multi: z.boolean().optional()
    })
    .refine(
      (question) =>
        question.recommended === undefined || question.recommended < question.options.length
    )
    .refine((question) => distinct(question.options.map((option) => option.label)))
)
export type ConnectorItemAskQuestion = z.infer<typeof ConnectorItemAskQuestion>

export const ConnectorItemAskContent = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.object({
      mode: z.literal('structured'),
      questions: z
        .array(ConnectorItemAskQuestion)
        .min(1)
        .max(L.maxQuestions)
        .refine((questions) => distinct(questions.map((question) => question.prompt)))
    }),
    z.object({
      mode: z.literal('prose'),
      text: z.string().trim().min(1).max(L.maxTextChars)
    })
  ])
)
export type ConnectorItemAskContent = z.infer<typeof ConnectorItemAskContent>

export const CONNECTOR_ITEM_ASK_TERMINAL_REASONS = [
  'answered',
  'continue_in_orca',
  'done',
  'canceled',
  'moved_on'
] as const
export type ConnectorItemAskTerminalReason = (typeof CONNECTOR_ITEM_ASK_TERMINAL_REASONS)[number]

export const ConnectorItemAskSyncRequest = lazyZodSchema(() => {
  const base = {
    v: z.literal(1),
    botId: OpaqueId,
    itemUid: OpaqueId,
    cycle: PositiveInt,
    revision: PositiveInt,
    conversation: ConnectorItemAskConversation
  }
  return z.discriminatedUnion('state', [
    z
      .object({
        ...base,
        state: z.literal('open'),
        askEventId: PositiveInt,
        itemNumber: z.number().int().min(1).max(L.maxItemNumber),
        title: z.string().trim().min(1).max(L.maxTitleChars),
        content: ConnectorItemAskContent,
        refresh: z.literal(true).optional()
      })
      .refine((request) => request.askEventId >= request.cycle),
    z.object({
      ...base,
      state: z.literal('terminal'),
      reason: z.enum(CONNECTOR_ITEM_ASK_TERMINAL_REASONS),
      title: z.string().trim().min(1).max(L.maxTitleChars).optional(),
      itemNumber: z.number().int().min(1).max(L.maxItemNumber).optional(),
      answer: z
        .object({
          /** The question answered; `picks`: the places of its chosen options, per question. */
          askEventId: PositiveInt,
          picks: z.array(z.array(z.number().int().min(0)).max(L.maxOptions)).max(L.maxQuestions)
        })
        .optional()
    })
  ])
})
export type ConnectorItemAskSyncRequest = z.infer<typeof ConnectorItemAskSyncRequest>

export const CONNECTOR_ITEM_ASK_SYNC_STATUSES = [
  'queued',
  'posted',
  'retired',
  'stale',
  'active_cycle_conflict',
  'failed'
] as const
export type ConnectorItemAskSyncStatus = (typeof CONNECTOR_ITEM_ASK_SYNC_STATUSES)[number]

export const ConnectorItemAskSyncResponse = lazyZodSchema(() =>
  z.object({
    status: z.enum(CONNECTOR_ITEM_ASK_SYNC_STATUSES),
    cycle: PositiveInt,
    revision: PositiveInt,
    receiptId: OpaqueId.optional(),
    error: z.string().min(1).max(L.maxPromptChars).optional()
  })
)
export type ConnectorItemAskSyncResponse = z.infer<typeof ConnectorItemAskSyncResponse>

export const ConnectorItemAnswerActor = lazyZodSchema(() =>
  z.object({
    userId: OpaqueId,
    role: z.enum(['owner', 'member']),
    name: DisplayName.optional(),
    viaAccount: OpaqueId.optional()
  })
)
export type ConnectorItemAnswerActor = z.infer<typeof ConnectorItemAnswerActor>

export const ConnectorItemAnswerEntry = lazyZodSchema(() =>
  z
    .object({
      optionIndices: z
        .array(
          z
            .number()
            .int()
            .min(0)
            .max(L.maxOptions - 1)
        )
        .max(L.maxOptions)
        .refine(distinct),
      text: z.string().trim().min(1).max(L.maxTextChars).optional()
    })
    .refine((entry) => entry.optionIndices.length > 0 || entry.text !== undefined)
)
export type ConnectorItemAnswerEntry = z.infer<typeof ConnectorItemAnswerEntry>

export const ConnectorItemAnswerPayload = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.object({
      mode: z.literal('structured'),
      answers: z
        .array(ConnectorItemAnswerEntry)
        .min(1)
        .max(L.maxQuestions)
        .refine(
          (answers) =>
            answers.reduce((sum, entry) => sum + (entry.text?.length ?? 0), 0) <= L.maxTextChars
        )
    }),
    z.object({
      mode: z.literal('prose'),
      text: z.string().trim().min(1).max(L.maxTextChars)
    })
  ])
)
export type ConnectorItemAnswerPayload = z.infer<typeof ConnectorItemAnswerPayload>

export const ItemAnswerDelivery = lazyZodSchema(() =>
  z
    .object({
      deliveryId: z.string().min(1),
      expiresAt: z.number().int().positive(),
      conversation: ConnectorItemAskConversation,
      kind: z.literal('item_answer'),
      botId: OpaqueId,
      itemUid: OpaqueId,
      cycle: PositiveInt,
      askEventId: PositiveInt,
      revision: PositiveInt,
      interactionId: OpaqueId,
      originConversation: ConnectorItemAskConversation,
      actor: ConnectorItemAnswerActor,
      answer: ConnectorItemAnswerPayload
    })
    .refine((delivery) => delivery.askEventId >= delivery.cycle)
)
export type ConnectorItemAnswerDelivery = z.infer<typeof ItemAnswerDelivery>
