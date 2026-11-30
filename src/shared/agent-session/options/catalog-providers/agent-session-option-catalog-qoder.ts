import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import { parseQoderModels } from '../../../source-control/ai/generation/commit-message-model-parsers'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from './agent-session-option-catalog-types'

const QODER_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'none', label: 'None' },
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra High' }
    ],
    defaultValue: 'high'
  },
  apply: {
    ...agentChoiceCliApply(
      'qoder',
      [
        {
          kind: 'value',
          names: ['--reasoning-effort'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--reasoning-effort'
    )
  }
}

function parseQoderCatalogModels(stdout: string): CatalogModel[] {
  return parseQoderModels(stdout).map(({ id, label, isDefault }) => ({
    id,
    label,
    ...(isDefault ? { isDefault } : {}),
    options: id.toLowerCase() === 'auto' ? [] : [QODER_EFFORT]
  }))
}

export const QODER_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [
    { id: 'auto', label: 'Auto', isDefault: true, options: [] },
    { id: 'ultimate', label: 'Ultimate', options: [QODER_EFFORT] },
    { id: 'fast', label: 'Fast', options: [] },
    { id: 'efficient', label: 'Efficient', options: [] }
  ],
  modelApply: {
    ...agentChoiceCliApply(
      'qoder',
      [
        {
          kind: 'value',
          names: ['-m', '--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    midSession: { kind: 'command', build: (value) => `/model ${String(value)}` }
  },
  unknownModelOptions: [QODER_EFFORT],
  listModels: { command: 'qodercli --list-models', parse: parseQoderCatalogModels }
}
