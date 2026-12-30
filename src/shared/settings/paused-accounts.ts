import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../agent-accounts/automatic-switch-providers'

const isAutomaticSwitchProvider = (key: string): key is AutomaticAccountSwitchProvider =>
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((provider) => provider === key)

export type PausedAccounts = Partial<Record<AutomaticAccountSwitchProvider, string[]>>

export const PausedAccountsSchema = lazyZodSchema(() =>
  z.object({
    claude: z.array(z.string()).optional(),
    codex: z.array(z.string()).optional(),
    antigravity: z.array(z.string()).optional(),
    opencode: z.array(z.string()).optional(),
    devin: z.array(z.string()).optional(),
    muse: z.array(z.string()).optional()
  } satisfies Record<AutomaticAccountSwitchProvider, z.ZodType>)
)

export function readPausedAccountIds(
  settings: { pausedAccounts?: PausedAccounts },
  provider: AutomaticAccountSwitchProvider
): Set<string> {
  const raw = settings.pausedAccounts?.[provider]
  return new Set(
    Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
  )
}

export function normalizePausedAccounts(
  raw: unknown,
  rosters?: {
    claude?: readonly { id: string }[]
    codex?: readonly { id: string }[]
  }
): PausedAccounts {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result: PausedAccounts = {}
  for (const [key, value] of Object.entries(raw)) {
    if (isAutomaticSwitchProvider(key) && Array.isArray(value)) {
      const allowed =
        (key === 'claude' || key === 'codex') && rosters?.[key]
          ? new Set(rosters[key].map((account) => account.id))
          : null
      const ids = [
        ...new Set(
          value.filter(
            (v): v is string =>
              typeof v === 'string' && v.length > 0 && (!allowed || allowed.has(v))
          )
        )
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

export function prunePausedAccountsOnStore(
  store:
    | {
        getSettings: () => { pausedAccounts?: PausedAccounts }
        updateSettings?: (updates: { pausedAccounts?: PausedAccounts }) => unknown
      }
    | undefined,
  provider: AutomaticAccountSwitchProvider,
  liveAccounts: readonly { id: string }[]
): void {
  const list = store?.getSettings().pausedAccounts?.[provider]
  if (!list?.length) {
    return
  }
  const liveIds = new Set(liveAccounts.map((account) => account.id))
  const next = list.filter((id) => liveIds.has(id))
  if (next.length !== list.length) {
    store?.updateSettings?.({ pausedAccounts: { [provider]: next } })
  }
}
