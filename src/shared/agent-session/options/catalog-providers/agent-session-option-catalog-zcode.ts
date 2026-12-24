import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export type ZcodeModelOption = { providerId: string; modelId: string }

export const ZCODE_EFFORT_LEVELS: readonly string[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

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

// ZCode applies model and reasoning effort over its app-server protocol in Chat mode only.
export const ZCODE_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {},
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: ZCODE_EFFORT_LEVELS.map((level) => ({ value: level, label: level })),
        defaultValue: ''
      },
      apply: {}
    }
  ]
}
