import type { GlobalSettings } from './global-settings-types'

type Provider = 'claude' | 'codex'
type Selection = { manual: number; auth: number }
export type CatalogSelection = Partial<Record<Provider, Selection>> & { skipPreload: boolean }

export function catalogHost(settings: GlobalSettings, provider: Provider) {
  return provider === 'claude'
    ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings.activeClaudeManagedAccountId ??
        null)
    : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null)
}

function authentication(settings: GlobalSettings, provider: Provider, id: string | null) {
  const accounts =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  const account = id ? accounts?.find((a) => a.id === id) : undefined
  return account ? `${account.lastAuthenticatedAt}:${account.signedOutAt ?? ''}` : ''
}

// Track event revisions separately from the host that owns answers to new requests.
export function nextCatalogSelection(
  before: GlobalSettings,
  updates: Partial<GlobalSettings>,
  prior?: CatalogSelection,
  automatic = false
): CatalogSelection | undefined {
  const skipPreload = automatic && !shouldWarmAccountCatalog(updates, automatic)
  // A metadata-only publication still needs its own preload decision.
  let next = skipPreload ? { ...prior, skipPreload } : prior
  const update = (provider: Provider) => {
    const after = { ...before, ...updates }
    const host = catalogHost(after, provider)
    const changed = host !== catalogHost(before, provider)
    const authChanged =
      authentication(before, provider, host) !== authentication(after, provider, host)
    if (!changed && !authChanged) {
      return
    }
    const previous = prior?.[provider]
    next = {
      ...next,
      skipPreload,
      [provider]: {
        manual: (previous?.manual ?? 0) + Number(changed && !automatic),
        auth: (previous?.auth ?? 0) + Number(authChanged)
      }
    }
  }
  if (
    'activeClaudeManagedAccountId' in updates ||
    'activeClaudeManagedAccountIdsByRuntime' in updates ||
    'claudeManagedAccounts' in updates
  ) {
    update('claude')
  }
  if (
    'activeCodexManagedAccountId' in updates ||
    'activeCodexManagedAccountIdsByRuntime' in updates ||
    'codexManagedAccounts' in updates
  ) {
    update('codex')
  }
  return next
}

export function catalogInvalidationKey(
  settings: GlobalSettings,
  provider: Provider,
  selection: CatalogSelection | undefined,
  boundId: string | null | undefined
) {
  const state = selection?.[provider]
  const manual = state?.manual ?? 0
  const auth =
    boundId === undefined ? (state?.auth ?? 0) : authentication(settings, provider, boundId)
  return `${manual}:${auth}`
}

// Settings that change which account or binary a new chat's agent runs under.
const MODEL_CATALOG_ACCOUNT_SETTINGS = [
  'codexManagedAccounts',
  'agentDefaultEnv',
  'agentCmdOverrides'
] as const

export function shouldWarmAccountCatalog(
  updates: Partial<GlobalSettings>,
  automaticAccountSelection?: boolean
): boolean {
  return (
    MODEL_CATALOG_ACCOUNT_SETTINGS.some((key) => key in updates) ||
    (!automaticAccountSelection &&
      ('claudeManagedAccounts' in updates ||
        'activeClaudeManagedAccountId' in updates ||
        'activeClaudeManagedAccountIdsByRuntime' in updates ||
        'activeCodexManagedAccountId' in updates ||
        'activeCodexManagedAccountIdsByRuntime' in updates))
  )
}
