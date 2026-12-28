import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const AccountId = lazyZodSchema(() => z.string().min(1).max(256))

export const WorkerLoginSetParams = lazyZodSchema(() =>
  z.object({
    agent: z.literal('claude'),
    accountId: AccountId,
    /** A `claude setup-token` value; validated and stored encrypted, never echoed back. */
    token: z.string().min(1).max(4096)
  })
)

export const WorkerLoginClearParams = lazyZodSchema(() =>
  z.object({ agent: z.literal('claude'), accountId: AccountId })
)

export const WorkerLoginListParams = lazyZodSchema(() => z.object({}).optional())

export type WorkerLoginState = { agent: 'claude'; accountId: string; hasWorkerLogin: boolean }

export type WorkerLoginList = {
  claude: { accountId: string; email: string; hasWorkerLogin: boolean }[]
}
