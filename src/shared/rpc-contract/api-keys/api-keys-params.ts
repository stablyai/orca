import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { API_KEY_HTTP_MAX_REQUEST_BYTES } from '../../api-keys/api-key-call-types'

const keyName = () => z.string().min(1).max(64)
/** The bot run's Orca token (ORCA_BOT_TOOLS_TOKEN); main checks it to know which bot is asking. */
const botToken = () => z.string().min(1).max(512).optional()

// Why strict: these name a key, never a value; an unknown field (say `value`) is refused rather than
// silently dropped, so no caller can believe it passed one.
export const ApiKeysList = lazyZodSchema(() => z.object({}).strict())

export const ApiKeysHttp = lazyZodSchema(() =>
  z
    .object({
      key: keyName(),
      url: z.string().min(1).max(8192),
      method: z.string().min(1).max(16).optional(),
      headers: z.array(z.string().max(8192)).max(64).optional(),
      /** base64, read by the CLI from stdin or a file. */
      body: z
        .string()
        .max(Math.ceil(API_KEY_HTTP_MAX_REQUEST_BYTES / 3) * 4 + 4)
        .optional(),
      botToken: botToken()
    })
    .strict()
)

export const ApiKeysRunStart = lazyZodSchema(() =>
  z
    .object({
      keys: z.array(keyName()).min(1).max(16),
      /** The command, shown in full to the person approving; main records the program's base name only. */
      command: z.array(z.string().max(4096)).min(1).max(256),
      botToken: botToken()
    })
    .strict()
)

/** A `keys run`'s id, which only the CLI that started it holds; never a bot launch's grants. */
export const ApiKeysRunLease = lazyZodSchema(() =>
  z
    .object({
      runId: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
    })
    .strict()
)
