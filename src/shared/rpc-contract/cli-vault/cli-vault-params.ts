import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { CLI_VAULT_MAX_TIMEOUT_MS, CLI_VAULT_NAME_MAX } from '../../cli-vault/cli-vault-types'

const botToken = () => z.string().min(1).max(512).optional()

export const CliVaultList = lazyZodSchema(() => z.object({}).strict())

export const CliVaultShieldStatus = lazyZodSchema(() => z.object({}).strict())

export const CliVaultRun = lazyZodSchema(() =>
  z
    .object({
      profile: z.string().min(1).max(CLI_VAULT_NAME_MAX),
      args: z.array(z.string().max(4096)).min(1).max(256),
      cwd: z.string().min(1).max(4096).optional(),
      timeoutMs: z.number().int().min(5_000).max(CLI_VAULT_MAX_TIMEOUT_MS).optional(),
      botToken: botToken()
    })
    .strict()
)

export const ProjectSecretsList = lazyZodSchema(() =>
  z
    .object({
      projectId: z.string().min(1).max(256).optional(),
      repoId: z.string().min(1).max(256).optional(),
      cwd: z.string().min(1).max(4096).optional()
    })
    .strict()
)

export const ProjectSecretsRun = lazyZodSchema(() =>
  z
    .object({
      projectId: z.string().min(1).max(256).optional(),
      repoId: z.string().min(1).max(256).optional(),
      secretNames: z.array(z.string().min(1).max(128)).max(64).optional(),
      command: z.array(z.string().max(4096)).min(1).max(256),
      cwd: z.string().min(1).max(4096),
      timeoutMs: z.number().int().min(5_000).max(CLI_VAULT_MAX_TIMEOUT_MS).optional(),
      botToken: botToken()
    })
    .strict()
)
