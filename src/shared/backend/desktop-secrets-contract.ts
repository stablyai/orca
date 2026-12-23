import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { SecretSealing } from '../secure-storage/secret-store'

export const DESKTOP_SECRETS_STATUS_METHOD = 'secrets.status'
export const DESKTOP_SECRETS_SEAL_METHOD = 'secrets.seal'
export const DESKTOP_SECRETS_UNSEAL_METHOD = 'secrets.unseal'

export const SecretSealingSchema = lazyZodSchema((): z.ZodType<SecretSealing> =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('os-keychain') }).strip(),
    z.object({ kind: z.literal('host-key'), warning: z.string() }).strip(),
    z.object({ kind: z.literal('none'), reason: z.string() }).strip()
  ])
)

export const DesktopSecretsStatusSchema = lazyZodSchema(() =>
  z
    .object({
      encryptionAvailable: z.boolean(),
      electronSyncAvailable: z.boolean(),
      protectionGap: z.string().nullable(),
      sealing: SecretSealingSchema,
      mockKeychain: z.boolean(),
      unconfirmedBackend: z.boolean().optional()
    })
    .strip()
)
export type DesktopSecretsStatus = z.infer<typeof DesktopSecretsStatusSchema>

export const DesktopSecretsSealParamsSchema = lazyZodSchema(() =>
  z.object({ plaintext: z.string(), format: z.literal('electron-sync').optional() }).strip()
)
export type DesktopSecretsSealParams = z.infer<typeof DesktopSecretsSealParamsSchema>

export const DesktopSecretsSealResultSchema = lazyZodSchema(() =>
  z.object({ ciphertext: z.string().min(1) }).strip()
)
export type DesktopSecretsSealResult = z.infer<typeof DesktopSecretsSealResultSchema>

export const DesktopSecretsUnsealParamsSchema = lazyZodSchema(() =>
  z.object({ ciphertext: z.string().min(1), format: z.literal('electron-sync').optional() }).strip()
)
export type DesktopSecretsUnsealParams = z.infer<typeof DesktopSecretsUnsealParamsSchema>

export const DesktopSecretsUnsealResultSchema = lazyZodSchema(() =>
  z
    .object({
      plaintext: z.string(),
      shouldReEncrypt: z.boolean()
    })
    .strip()
)
export type DesktopSecretsUnsealResult = z.infer<typeof DesktopSecretsUnsealResultSchema>
