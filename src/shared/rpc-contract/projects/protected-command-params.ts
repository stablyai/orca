import { z } from 'zod'
import { isProtonPassReference } from '../../project/secrets/project-secret-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const visible = () =>
  z
    .string()
    .max(4096)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u)

export const ProtectedCommandRequest = lazyZodSchema(() =>
  z.strictObject({
    projectId: visible().min(1),
    cwd: visible().min(1),
    argv: z.array(visible()).min(1).max(64),
    variable: z
      .string()
      .max(128)
      .regex(/^[A-Z_][A-Z0-9_]*$/),
    source: visible().refine(
      (value) => value === 'temporary' || isProtonPassReference(value),
      'Expected temporary or pass://vault/item/field'
    )
  })
)

export const ProtectedCommandReview = lazyZodSchema(() =>
  z.strictObject({ projectId: visible().min(1) })
)

export const ProtectedCommandAnswer = lazyZodSchema(() =>
  z.strictObject({
    projectId: visible().min(1),
    runtimeId: z.string().min(1),
    requestId: z.uuid(),
    approve: z.boolean(),
    temporary: z
      .string()
      .min(1)
      .max(16_384)
      .refine((value) => !value.includes('\0'))
      .optional()
  })
)

export type ProtectedCommand = z.infer<typeof ProtectedCommandRequest>
export type PendingProtectedCommand = ProtectedCommand & {
  requestId: string
  runtimeId: string
  expiresAt: number
}
export type ProtectedCommandResult = {
  code: number
  stdout: string
  stderr: string
}
