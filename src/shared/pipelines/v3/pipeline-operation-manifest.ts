import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'

export const OperationId = lazyZodSchema(() => z.string().min(1).max(192))
export const OperationDigest = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
export const OperationRevision = lazyZodSchema(() => z.number().int().positive())
export const OperationPin = lazyZodSchema(() =>
  z.strictObject({
    id: OperationId,
    revision: OperationRevision,
    digest: OperationDigest
  })
)
export type OperationPin = z.infer<typeof OperationPin>

const ArtifactName = lazyZodSchema(() => z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/))
export const OperationExecutor = lazyZodSchema(() =>
  z.strictObject({
    kind: z.literal('argv'),
    platform: OperationId,
    interpreter: z.strictObject({ installationId: OperationId, sha256: OperationDigest }),
    artifact: z.strictObject({ path: ArtifactName, sha256: OperationDigest }),
    argv: z
      .array(
        z.union([
          z
            .string()
            .max(4096)
            .refine((value) => !value.includes('\0')),
          z.strictObject({ installedArtifact: ArtifactName })
        ])
      )
      .max(32),
    cwd: z.literal('isolatedRunner'),
    allowedEnv: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()),
    credentialRefs: z.array(OperationId).max(32),
    successExitCodes: z.array(z.number().int().min(0).max(255)).min(1).max(32),
    timeoutMs: z.number().int().positive().max(120_000),
    maxOutputBytes: z.number().int().positive().max(262_144)
  })
)
export type OperationExecutor = z.infer<typeof OperationExecutor>

export const OperationManifest = lazyZodSchema(() =>
  z.strictObject({
    body: z.strictObject({
      id: OperationId,
      revision: OperationRevision,
      executor: OperationExecutor,
      input: z.strictObject({
        channel: z.literal('stdin-json'),
        schema: z.record(z.string(), z.unknown())
      }),
      result: z.strictObject({
        channel: z.literal('stdout-json'),
        schema: z.record(z.string(), z.unknown())
      }),
      intent: z.strictObject({
        kind: z.enum(['read', 'write']),
        namespace: OperationId,
        instanceKeyFromInput: OperationId,
        adapter: OperationId,
        grant: OperationId
      }),
      requiredPostconditions: z.array(OperationId).min(1).max(16),
      export: z.record(
        z.string(),
        z.strictObject({ from: z.literal('verifiedResult'), key: OperationId })
      ),
      replay: z.strictObject({ requiresTargetIdempotency: z.boolean() }),
      cleanup: z
        .strictObject({
          kind: z.literal('separateOwnedEffect'),
          adapter: OperationId,
          grant: OperationId
        })
        .optional()
    }),
    digest: OperationDigest
  })
)
export type OperationManifest = z.infer<typeof OperationManifest>

// The runtime supplies the same canonical-json@1 and data-schema@1 implementations as the compiler.
export type OperationDataCodec = {
  encode(value: unknown): string
  decode(text: string): unknown
  validateSchema(schema: Record<string, unknown>): void
  validateValue(schema: Record<string, unknown>, value: unknown): void
}
