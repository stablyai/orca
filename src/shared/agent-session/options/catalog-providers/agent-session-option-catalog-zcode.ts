import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// Fallback when no live listing is available; scoped to launch so bot and picker menus stay open.
const ZCODE_LAUNCH_EFFORTS = ['low', 'high', 'max'] as const

/** ZCode chats require a `providerId/modelId` selector; bare or malformed ids cannot be applied. */
export function isZcodeModelOptionId(value: string): boolean {
  if (value.trim() !== value) {
    return false
  }
  const slash = value.indexOf('/')
  if (slash <= 0 || slash >= value.length - 1) {
    return false
  }
  return value.slice(0, slash).trim().length > 0 && value.slice(slash + 1).trim().length > 0
}

export function zcodeModelOptionIdRefusal(value: string): string | undefined {
  return isZcodeModelOptionId(value)
    ? undefined
    : `Agent zcode needs a provider/model id, such as account:bigmodel-individual-coding-plan/GLM-5.4; got ${value}.`
}

// No launchArgs, so a terminal start keeps refusing --model and --effort.
export const ZCODE_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Ids are the provider/model rows of the host listing (`orca agent models --agent zcode`).
  models: [],
  modelApply: {},
  unknownModelLaunchOnlyEfforts: ZCODE_LAUNCH_EFFORTS
}
