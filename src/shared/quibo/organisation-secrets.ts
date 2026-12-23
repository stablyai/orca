import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Development is Orca's own project secrets; the other two never reach a terminal or an agent. */
export const QUIBO_KEPT_ENVIRONMENTS = ['staging', 'production'] as const
export type QuiboKeptEnvironment = (typeof QUIBO_KEPT_ENVIRONMENTS)[number]

const SecretSummarySchema = lazyZodSchema(() =>
  z.object({ name: z.string(), updatedAt: z.number() })
)

const AppSecretsSchema = lazyZodSchema(() =>
  z.object({
    staging: z.array(SecretSummarySchema),
    production: z.array(SecretSummarySchema),
    /** Organisation secrets that the app has its own Development value for. */
    overridden: z.array(z.string()),
    /** Names Quibo added to the app's Orca list to pass on an organisation secret. */
    addedNames: z.array(z.string()),
    /** The app's own Development credentials that Quibo keeps away from its terminals. */
    heldBack: z.array(z.string()).default([]),
    /** Why the app does or does not get the organisation's secrets. */
    sharing: z.enum(['given', 'several-organisations', 'apps-unread', 'not-matched'])
  })
)

export const QuiboSecretsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      /** The operating system can seal new values on this computer. */
      canSeal: z.boolean(),
      organisation: z.array(SecretSummarySchema),
      app: AppSecretsSchema.nullable(),
      /** Credentials stay away from terminals and agents; Quibo uses them itself. */
      guarded: z.boolean().default(false),
      /** Some app still has an older copy, or none. */
      deliveryIncomplete: z.boolean()
    }),
    z.object({
      status: z.literal('refused'),
      reason: z.enum(['no-organisation', 'no-app', 'cannot-seal', 'name', 'file', 'missing'])
    })
  ])
)

export type QuiboSecretSummary = z.infer<typeof SecretSummarySchema>
export type QuiboAppSecretsState = z.infer<typeof AppSecretsSchema>
export type QuiboSecrets = z.infer<typeof QuiboSecretsSchema>
export type QuiboSecretsReady = Extract<QuiboSecrets, { status: 'ready' }>
export type QuiboSecretsRefusal = Extract<QuiboSecrets, { status: 'refused' }>['reason']

/** An organisation's secret, or one environment of an app of it. */
export type QuiboSecretAddress = {
  orgName: string
  app?: { projectId: string; environment: QuiboKeptEnvironment }
  name: string
}

export type QuiboRevealedSecret = { value: string } | { refused: QuiboSecretsRefusal }
