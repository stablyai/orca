import type { AgentSessionModelCatalogResult } from '../../agent-session/agent-session-model-catalog-wire'

export async function readQuickCommandModels(
  read: (wait: boolean) => Promise<AgentSessionModelCatalogResult>
) {
  const initial = await read(false)
  const catalog = initial.listingInProgress ? await read(true) : initial
  return catalog.origin === 'unknown' ||
    catalog.unavailable ||
    catalog.listingInProgress ||
    catalog.waitExpired
    ? []
    : catalog.models
}
