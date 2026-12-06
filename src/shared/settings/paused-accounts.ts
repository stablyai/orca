import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { AutomaticAccountSwitchProvider } from './host-owned-settings'

export type PausedAccounts = Partial<Record<AutomaticAccountSwitchProvider, string[]>>

export const PausedAccountsSchema = lazyZodSchema(() =>
  z.object({
    claude: z.array(z.string()).optional(),
    codex: z.array(z.string()).optional(),
    antigravity: z.array(z.string()).optional()
  } satisfies Record<AutomaticAccountSwitchProvider, z.ZodType>)
)

export const PausedAccountsUpdateSchema = lazyZodSchema(() => PausedAccountsSchema.strict())

export function readPausedAccountIds(
  settings: { pausedAccounts?: PausedAccounts },
  provider: AutomaticAccountSwitchProvider
): Set<string> {
  const raw = settings.pausedAccounts?.[provider]
  return new Set(
    Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
  )
}

export function normalizePausedAccounts(raw: unknown): PausedAccounts {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result: PausedAccounts = {}
  for (const [key, value] of Object.entries(raw)) {
    if ((key === 'claude' || key === 'codex' || key === 'antigravity') && Array.isArray(value)) {
      const ids = [
        ...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0))
      ]
      if (ids.length > 0) {
        result[key] = ids
      }
    }
  }
  return result
}

export function samePausedAccountIds(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined
): boolean {
  if (left === right) {
    return true
  }
  const a = left ?? []
  const b = right ?? []
  return a.length === b.length && a.every((id, index) => id === b[index])
}
