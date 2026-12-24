import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export type ZcodeModelOption = { providerId: string; modelId: string }

export function parseZcodeModelOption(value: unknown): ZcodeModelOption | null {
  if (typeof value !== 'string' || /[\s\p{Cc}]/u.test(value)) {
    return null
  }
  // Provider IDs can include an account prefix and model IDs can be namespaced.
  const slash = value.indexOf('/')
  if (slash <= 0 || value.endsWith('/') || value.includes('//')) {
    return null
  }
  return { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) }
}

export const ZCODE_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {}
}
