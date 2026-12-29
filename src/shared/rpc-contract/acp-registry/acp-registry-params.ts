import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const REGISTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const singleLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\0') && !/[\r\n]/.test(value), 'must be one line')

export const AcpRegistryListParams = lazyZodSchema(() => z.object({}).strict())

export const AcpRegistryInstallParams = lazyZodSchema(() =>
  z
    .object({
      registryId: z.string().regex(REGISTRY_ID_PATTERN, 'Invalid ACP registry id'),
      distribution: z.enum(['binary', 'npx', 'uvx']),
      env: z
        .record(
          z.string().regex(ENV_KEY_PATTERN, 'Invalid environment variable name'),
          singleLine(4096)
        )
        .optional()
    })
    .strict()
)

export const AcpRegistryRemoveRuntimeParams = lazyZodSchema(() =>
  z
    .object({
      registryId: z.string().regex(REGISTRY_ID_PATTERN, 'Invalid ACP registry id')
    })
    .strict()
)

export const AcpRegistryProbeParams = lazyZodSchema(() =>
  z
    .object({
      command: singleLine(1024).refine((value) => value.trim().length > 0, 'Command is required'),
      args: z.array(singleLine(4096)).max(64).default([]),
      env: z
        .record(
          z.string().regex(ENV_KEY_PATTERN, 'Invalid environment variable name'),
          singleLine(4096)
        )
        .optional()
    })
    .strict()
)
