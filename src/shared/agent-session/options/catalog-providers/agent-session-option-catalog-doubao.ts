import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const DOUBAO_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'doubao',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: levels.map((value) => ({
          value,
          label: value.charAt(0).toUpperCase() + value.slice(1)
        })),
        defaultValue: ''
      },
      apply: agentChoiceCliApply(
        'doubao',
        [
          {
            kind: 'value',
            names: ['--effort'],
            lift: 'separate-and-long-equals',
            recognizes: (value) => levels.includes(value)
          }
        ],
        '--effort'
      )
    }
  ]
}
