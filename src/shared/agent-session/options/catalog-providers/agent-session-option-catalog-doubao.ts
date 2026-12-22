import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

function doubaoEffortOption(efforts: readonly string[], defaultValue: string): CatalogOption {
  return {
    id: 'effort',
    label: 'Reasoning effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices: efforts.map((value) => ({ value, label: EFFORT_LABELS[value] ?? value })),
      defaultValue
    },
    apply: {
      ...agentChoiceCliApply(
        'doubao',
        [
          {
            kind: 'value',
            names: ['--effort'],
            lift: 'separate-and-long-equals'
          }
        ],
        '--effort'
      )
    }
  }
}

const DOUBAO_MODELS = [
  {
    id: '9',
    label: 'Auto',
    isDefault: true,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium'
  },
  {
    id: 'seed-2-2-preview',
    label: '豆包 2.2 Turbo',
    isDefault: false,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high'
  },
  {
    id: 'person-deepseek-v4-1-flash-261017',
    label: 'DeepSeek V4.1 Flash',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'seed-lite-7b',
    label: '豆包 2.1 Lite',
    isDefault: false,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium'
  },
  {
    id: 'person-kimi-k3-1-pro-highspeed-261111',
    label: 'Kimi K3.1 Pro 高速',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-kimi-k3-1-pro-261111',
    label: 'Kimi K3.1 Pro',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-qwen4-max',
    label: 'Qwen 4 Max',
    isDefault: false,
    efforts: ['low', 'high', 'xhigh'],
    defaultEffort: 'high'
  },
  {
    id: 'person-glm-5-4',
    label: 'GLM 5.4',
    isDefault: false,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-deepseek-v4-pro-ga-260813',
    label: 'DeepSeek V4 Pro',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-kimi-k3-261111',
    label: 'Kimi K3',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-glm-5-3-261111',
    label: 'GLM 5.3',
    isDefault: false,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-glm-5-3-flash-261111',
    label: 'GLM 5.3 Flash',
    isDefault: false,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-qwen3-8-max',
    label: 'Qwen 3.8 Max',
    isDefault: false,
    efforts: ['low', 'high', 'xhigh'],
    defaultEffort: 'high'
  },
  {
    id: 'person-qwen3-8-flash',
    label: 'Qwen 3.8 Flash',
    isDefault: false,
    efforts: ['low', 'high', 'xhigh'],
    defaultEffort: 'high'
  },
  {
    id: 'person-minimax-m4',
    label: 'MiniMax M4',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-minimax-m4-highspeed',
    label: 'MiniMax M4 高速',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: 'person-mimo-v2-6-pro',
    label: 'MiMo V2.6 Pro',
    isDefault: false,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high'
  },
  {
    id: 'person-mimo-v2-6-flash',
    label: 'MiMo V2.6 Flash',
    isDefault: false,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high'
  },
  {
    id: 'person-step-5',
    label: 'Step 5',
    isDefault: false,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high'
  },
  {
    id: '4',
    label: 'Doubao 2.1 Turbo',
    isDefault: false,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high'
  }
] as const

export const DOUBAO_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Snapshot from `doubao model list --json`; each model advertises its own efforts.
  models: DOUBAO_MODELS.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.isDefault ? { isDefault: true } : {}),
    options: [doubaoEffortOption(model.efforts, model.defaultEffort)]
  })),
  modelApply: {
    ...agentChoiceCliApply(
      'doubao',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    )
  },
  unknownModelOptions: [doubaoEffortOption(['low', 'medium', 'high', 'xhigh', 'max'], 'high')]
}
