// The saved provider accounts a bot's own sessions launch on instead of this computer's selection.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The providers a bot can keep an account of its own for. Their saved accounts each have a home
 *  of their own, so two can run at once. Devin's do too, but its chats are not wired to this yet. */
export const BOT_ACCOUNT_PROVIDERS = ['claude', 'codex', 'opencode'] as const
export type BotAccountProvider = (typeof BOT_ACCOUNT_PROVIDERS)[number]

export const BOT_ACCOUNT_PROVIDER_LABELS: Record<BotAccountProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode'
}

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
  z
    .object({
      claude: AccountId.optional(),
      codex: AccountId.optional(),
      opencode: AccountId.optional()
    })
    .strict()
)
export type BotAccounts = z.infer<typeof BotAccountsSchema>

/** One update's changes: an id sets that provider's account, null puts it back on the computer's. */
export const BotAccountsUpdateSchema = lazyZodSchema(() =>
  z
    .object({
      claude: AccountId.nullable().optional(),
      codex: AccountId.nullable().optional(),
      opencode: AccountId.nullable().optional()
    })
    .strict()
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

/** The provider whose saved accounts `agent` signs in with; null for an agent with none. */
export function botAccountProviderOfAgent(agent: string): BotAccountProvider | null {
  // Both OpenCode chat agents read the one OpenCode data store.
  return agent === 'opencode2' ? 'opencode' : isBotAccountProvider(agent) ? agent : null
}
