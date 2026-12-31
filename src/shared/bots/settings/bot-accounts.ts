// Which saved account a bot runs on, one per account provider. Keys are open: a provider this version
// doesn't know is kept as saved, and only the bot's host decides what a key means.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isPlainRecord } from '../../validation/plain-record'

/** By provider key: the saved account's id, or null where the saved value can't be read. */
export type BotAccounts = Record<string, string | null>

/** The key a wholly unreadable value is kept under, so no provider reads as "never chosen". */
export const BOT_ACCOUNTS_UNREADABLE = '*'

/** What stays of an unreadable value once its known providers are settled one by one: it may have
 *  named a provider only a newer Orca knows, so agents tied to no known one keep refusing. */
export const BOT_ACCOUNTS_UNRECOGNIZED = 'unrecognized'

function readBotAccounts(value: unknown): BotAccounts | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainRecord(value)) {
    return { [BOT_ACCOUNTS_UNREADABLE]: null }
  }
  return Object.fromEntries(
    Object.entries(value).map(([provider, id]) => [
      provider,
      typeof id === 'string' && id.trim() ? id : null
    ])
  )
}

/** Damage never reads as unset: it would start the bot on another account than its owner chose. */
export const BotAccountsSchema = lazyZodSchema(() =>
  z.unknown().transform(readBotAccounts).optional()
)

/** One provider's change: an account by id, email or label as its owner typed it; null follows the
 *  computer's selection again. The host resolves it and saves the id. */
export const BotAccountEditSchema = lazyZodSchema(() =>
  z
    .object({
      provider: z.string().trim().min(1).max(64),
      account: z.string().trim().min(1).max(320).nullable()
    })
    .strict()
)
export type BotAccountEdit = z.infer<typeof BotAccountEditSchema>

/** `accounts` after one provider's change; undefined once no provider has its own account. */
export function withBotAccount(
  accounts: BotAccounts | undefined,
  provider: string,
  accountId: string | null
): BotAccounts | undefined {
  const next = Object.fromEntries(
    Object.entries(accounts ?? {}).filter(
      ([key]) => key !== provider && key !== BOT_ACCOUNTS_UNREADABLE
    )
  )
  if (accountId !== null) {
    next[provider] = accountId
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** A provider bots can pick an account of, as the bot's host lists it for its owner. */
export type BotAccountProviderChoice = {
  provider: string
  label: string
  /** The agents whose chats run on this provider's accounts. */
  agents: string[]
  accounts: { id: string; label: string; unavailable?: string }[]
}

export const BOT_ACCOUNT_REFUSAL =
  'Only your owner can change which account you run on, in Orca. In a chat it takes a turn of only their own messages; Settings in Orca always works. Nothing was changed: tell whoever asked.'
