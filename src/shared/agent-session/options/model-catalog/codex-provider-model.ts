import type { AgentSessionModelCatalogResult } from '../../agent-session-wire'

const PREFIX = 'codex-provider:'

// Plain text a shell passes to --model unchanged; the provider is escaped so the first slash ends it.
export function codexProviderModelId(provider: string, model: string): string {
  return `${PREFIX}${encodeURIComponent(provider)}/${model}`
}

export function isCodexProviderModelId(id: string): boolean {
  return id.startsWith(PREFIX)
}

/** What two ids share when one chat can switch between them: '' is the account's own provider. */
export function codexModelProviderKey(id: string | undefined): string {
  if (!id || !isCodexProviderModelId(id)) {
    return ''
  }
  const slash = id.indexOf('/')
  return slash === -1 ? id : id.slice(0, slash + 1)
}

/** The id of a model Codex names plainly on a chat's own provider. */
export function codexChatModelId(model: string, provider: string | undefined): string {
  return provider === undefined ? model : codexProviderModelId(provider, model)
}

export function parseCodexModelId(id: string): { model: string; provider?: string } {
  if (!isCodexProviderModelId(id)) {
    return { model: id }
  }
  const pair = id.slice(PREFIX.length)
  const slash = pair.indexOf('/')
  const model = slash > 0 ? pair.slice(slash + 1) : ''
  let provider = ''
  try {
    provider = slash > 0 ? decodeURIComponent(pair.slice(0, slash)) : ''
  } catch {
    // A broken escape names no provider.
  }
  // Only the spelling the catalog lists selects a provider.
  if (!provider.trim() || !model.trim() || codexProviderModelId(provider, model) !== id) {
    throw new Error('Invalid configured Codex model selection')
  }
  return { provider, model }
}

/** Why a typed `--model` cannot name a configured model; `undefined` when it can. */
export function codexModelIdRefusal(id: string): string | undefined {
  try {
    parseCodexModelId(id)
    return undefined
  } catch {
    return `Agent codex needs a configured model id as \`orca agent models --agent codex\` lists it, such as codex-provider:local/my-model; got ${id}.`
  }
}

/** What a client that can't show other providers' models is told of a listing. */
export function catalogWithoutCodexProviderModels(
  catalog: AgentSessionModelCatalogResult
): AgentSessionModelCatalogResult {
  if (catalog.origin === 'unknown') {
    return catalog
  }
  const models = catalog.models.filter(({ id }) => !isCodexProviderModelId(id))
  if (models.length > 0) {
    return { ...catalog, models }
  }
  const { listingInProgress, waitExpired, unavailable } = catalog
  return {
    origin: 'unknown',
    ...(listingInProgress ? { listingInProgress } : {}),
    ...(waitExpired ? { waitExpired } : {}),
    ...(unavailable ? { unavailable } : {})
  }
}
