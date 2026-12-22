import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

export const MCODE_EFFORT_CHOICES = [
  { value: 'default', label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

export const MCODE_ON_OFF_EFFORT_CHOICES = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' }
]

/** The models mcode ships built in; a session lists each as `minimax/<model>`. */
export const MCODE_MODEL_LABELS = {
  'MiniMax-M4': 'MiniMax M4',
  'MiniMax-M3.1-Flash': 'MiniMax M3.1 Flash',
  'MiniMax-M3': 'MiniMax M3'
} as const

/** The model mcode runs until its `config.yaml` names another. */
export const MCODE_DEFAULT_MODEL_ID = 'minimax/MiniMax-M3.1-Flash'

type EffortChoice = { value: string; label: string }

// The `mcode` TUI reads effort from its config, so this choice reaches chats only.
function mcodeEffort(choices: EffortChoice[], defaultValue: string): CatalogOption {
  return {
    id: 'effort',
    label: 'Reasoning effort',
    category: 'thought_level',
    kind: { type: 'select', choices, defaultValue },
    apply: {
      midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
    }
  }
}

export const MCODE_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  structuredSessionSeed: true,
  supportsWorkerLaunchPreferences: true,
  models: [
    {
      id: 'minimax/MiniMax-M4',
      label: MCODE_MODEL_LABELS['MiniMax-M4'],
      contextWindowTokens: 400_000,
      options: [mcodeEffort(MCODE_EFFORT_CHOICES, 'default')]
    },
    {
      id: 'minimax/MiniMax-M3.1-Flash',
      label: MCODE_MODEL_LABELS['MiniMax-M3.1-Flash'],
      contextWindowTokens: 512_000,
      options: [mcodeEffort(MCODE_EFFORT_CHOICES, 'default')]
    },
    // Listed as the model a chat names; its thinking switch is this row's effort.
    {
      id: 'minimax/MiniMax-M3',
      label: MCODE_MODEL_LABELS['MiniMax-M3'],
      contextWindowTokens: 512_000,
      options: [mcodeEffort(MCODE_ON_OFF_EFFORT_CHOICES, 'on')]
    }
  ],
  modelApply: {
    cli: [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
    launchArgs: (value) => ['-m', String(value)],
    midSession: { kind: 'agent-picker', command: '/model' }
  },
  unknownModelOptions: []
}
