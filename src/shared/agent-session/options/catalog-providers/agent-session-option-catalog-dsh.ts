import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// DSH ACP advertises model-specific reasoning_effort options; '' maps to 'default' in DSH_ACP_DIALECT.
export const DSH_EFFORT_LEVELS: readonly string[] = [
  'default',
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

// Why: DSH supports session-only model/effort overrides natively over ACP chat, not via CLI flags.
export const DSH_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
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
        choices: DSH_EFFORT_LEVELS.map((level) => ({ value: level, label: level })),
        defaultValue: ''
      },
      apply: {}
    }
  ]
}
