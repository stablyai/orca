import * as z from 'zod'
import { RuntimeHostDescriptorSchema } from '../remote-runtime/host-status/runtime-host-descriptor'
import { lazyZodSchema, unwrapLazyZodSchema } from '../schema/lazy-zod-schema'
import { BotCreate } from './bots-lifecycle-params'

const installationIdSchema = () => RuntimeHostDescriptorSchema.shape.installationId

export const BotOfferKey = lazyZodSchema(() => BotCreate.shape.fromOffer.unwrap().strict())
export type BotOfferKey = z.infer<typeof BotOfferKey>

export const BotRemoteOfferCreateParams = lazyZodSchema(() =>
  BotCreate.omit({
    clientWriteId: true,
    fromOffer: true,
    fromShare: true,
    handOff: true,
    takingOver: true,
    importFrom: true
  }).strict()
)
export type BotRemoteOfferCreateParams = z.infer<typeof BotRemoteOfferCreateParams>

export const BotRemoteOfferReserve = lazyZodSchema(() =>
  z.strictObject({
    offer: unwrapLazyZodSchema(BotOfferKey),
    destinationInstallationId: installationIdSchema(),
    create: unwrapLazyZodSchema(BotRemoteOfferCreateParams)
  })
)

export const BotRemoteOfferReservation = lazyZodSchema(() =>
  unwrapLazyZodSchema(BotRemoteOfferReserve)
    .omit({ create: true })
    .extend({
      sourceInstallationId: installationIdSchema(),
      attemptId: z.uuid(),
      digest: z.string().regex(/^[a-f0-9]{64}$/)
    })
)
export type BotRemoteOfferReservation = z.infer<typeof BotRemoteOfferReservation>

const BotRemoteOfferResult = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('abandoned') }),
    z.strictObject({ state: z.enum(['created', 'deleted']), botId: z.string().min(1) })
  ])
)

export const BotRemoteOfferReceipt = lazyZodSchema(() =>
  z.strictObject({ reservation: BotRemoteOfferReservation, result: BotRemoteOfferResult })
)
export type BotRemoteOfferReceipt = z.infer<typeof BotRemoteOfferReceipt>

export const BotRemoteOfferSubmit = lazyZodSchema(() =>
  z.strictObject({ reservation: BotRemoteOfferReservation, create: BotRemoteOfferCreateParams })
)

export type BotOfferSourceState = {
  reservation: BotRemoteOfferReservation
  result?: Exclude<BotRemoteOfferReceipt['result'], { state: 'abandoned' }>
}

export type BotOfferDestinationState = {
  reservation: BotRemoteOfferReservation
} & (
  | { state: 'abandoned' }
  | { state: 'pending'; botId: string }
  | { state: 'created'; botId: string; kickoffPending?: true }
)

export type BotOfferRows = {
  botOfferSource: BotOfferSourceState
  botOfferDestination: BotOfferDestinationState
}

export function botOfferSourceKey({ botId, offerId }: BotOfferKey): string {
  return JSON.stringify([botId, offerId])
}
