import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const referenceText = () =>
  z
    .string()
    .regex(/^[^\p{Cc}]*$/u)
    .trim()
const infisicalEnvironment = () => referenceText().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const infisicalPath = () =>
  referenceText()
    .max(1024)
    .regex(/^\/(?:[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)?$/)
    .refine((value) => !value.split('/').some((segment) => segment === '.' || segment === '..'))

export const InfisicalConnector = lazyZodSchema(() =>
  z.strictObject({
    enabled: z.boolean(),
    infisicalProjectId: referenceText().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
    environment: infisicalEnvironment(),
    path: infisicalPath()
  })
)

export const InfisicalBindingInput = lazyZodSchema(() =>
  z.strictObject({
    projectId: referenceText().min(1),
    name: referenceText().min(1),
    kind: z.literal('infisical'),
    secretKey: referenceText().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,255}$/),
    environment: infisicalEnvironment().optional(),
    path: infisicalPath().optional()
  })
)
