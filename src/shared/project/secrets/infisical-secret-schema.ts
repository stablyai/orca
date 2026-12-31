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

export const InfisicalHostAuthSelectionSchema = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('machine') }),
    z.strictObject({
      mode: z.literal('cli-session'),
      profile: referenceText()
        .regex(/^[A-Za-z0-9][A-Za-z0-9@._+-]{0,253}$/)
        .refine(
          (value) =>
            !(value.startsWith('st.') && !value.includes('@')) &&
            !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(value)
        )
    })
  ])
)

export const InfisicalHostAuthGet = lazyZodSchema(() =>
  z.strictObject({ projectId: referenceText().min(1) })
)

export const InfisicalMachineToken = lazyZodSchema(() =>
  z
    .string()
    .regex(/^[!-~]{1,8192}$/)
    .refine((value) => !value.startsWith('st.'))
)

const machineChange = () =>
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('keep') }),
    z.strictObject({ action: z.literal('environment') }),
    z.strictObject({ action: z.literal('remove') }),
    z.strictObject({
      action: z.literal('replace'),
      domain: referenceText().max(512),
      token: InfisicalMachineToken
    })
  ])

export const InfisicalAuthVerify = lazyZodSchema(() =>
  z.strictObject({
    projectId: referenceText().min(1),
    expectedConnectorStamp: z.string().max(2048),
    expectedAuthRevision: z.string().uuid().nullable(),
    connection: z.discriminatedUnion('mode', [
      z.strictObject({
        mode: z.literal('cli-session'),
        profile: InfisicalHostAuthSelectionSchema.options[1].shape.profile.optional(),
        listProfiles: z.literal(true).optional()
      }),
      z.strictObject({ mode: z.literal('machine'), change: machineChange() })
    ])
  })
)

export const InfisicalConnectorSync = lazyZodSchema(() =>
  z.strictObject({
    projectId: referenceText().min(1),
    change: z
      .strictObject({
        expectedConnectorStamp: z.string().max(2048),
        connector: InfisicalConnector.nullable()
      })
      .optional()
  })
)

export const InfisicalHostAuthSet = lazyZodSchema(() =>
  z
    .union([
      z.strictObject({
        projectId: referenceText().min(1),
        infisicalProjectId: InfisicalConnector.shape.infisicalProjectId,
        environment: InfisicalConnector.shape.environment,
        path: InfisicalConnector.shape.path,
        expectedConnectorStamp: z.string().max(2048).optional(),
        expectedAuthRevision: z.string().uuid().nullable().optional(),
        machine: machineChange().optional(),
        updateConnector: z.literal(true).optional(),
        selection: InfisicalHostAuthSelectionSchema
      }),
      z.strictObject({
        projectId: referenceText().min(1),
        expectedConnectorStamp: z.string().max(2048).optional(),
        expectedAuthRevision: z.string().uuid().nullable().optional(),
        updateConnector: z.literal(true).optional(),
        selection: z.null()
      })
    ])
    .refine((value) => !value.updateConnector || value.expectedConnectorStamp !== undefined)
    .refine((value) => !('machine' in value) || value.selection?.mode === 'machine')
)
