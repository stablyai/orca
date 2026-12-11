// The saved provider accounts a bot's own sessions launch on instead of this computer's selection.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The providers a bot can keep an account of its own for. */
export const BOT_ACCOUNT_PROVIDERS = ['claude'] as const
export type BotAccountProvider = (typeof BOT_ACCOUNT_PROVIDERS)[number]

// Same shape the launch receipt accepts for a managed account id.
const AccountId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .regex(/^[a-zA-Z0-9_-]+$/)
)

/** A saved account id per provider. A provider left out follows the computer's selected account,
 *  and so does one whose account was removed since. Older hosts drop the field. */
export const BotAccountsSchema = lazyZodSchema(() =>
  z.object({ claude: AccountId.optional() }).strict()
)
export type BotAccounts = z.infer<typeof BotAccountsSchema>

/** One update's changes: an id sets that provider's account, null puts it back on the computer's. */
export const BotAccountsUpdateSchema = lazyZodSchema(() =>
  z.object({ claude: AccountId.nullable().optional() }).strict()
)
export type BotAccountsUpdate = z.infer<typeof BotAccountsUpdateSchema>

/** `current` with `update` merged in; undefined when no provider keeps an account. */
export function withBotAccountsUpdate(
  current: BotAccounts | undefined,
  update: BotAccountsUpdate
): BotAccounts | undefined {
  const next: BotAccounts = { ...current }
  for (const provider of BOT_ACCOUNT_PROVIDERS) {
    const accountId = update[provider]
    if (accountId === null) {
      delete next[provider]
    } else if (accountId !== undefined) {
      next[provider] = accountId
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function isBotAccountProvider(value: string): value is BotAccountProvider {
  return BOT_ACCOUNT_PROVIDERS.some((provider) => provider === value)
}
