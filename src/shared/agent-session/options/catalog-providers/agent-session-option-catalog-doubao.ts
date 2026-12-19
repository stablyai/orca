import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const DOUBAO_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'doubao',
    [{ kind: 'value', names: ['--model'], lift: 'never' }],
    '--model'
  ),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: EFFORT_LEVELS.map((value) => ({ value, label: value })),
        defaultValue: ''
      },
      apply: agentChoiceCliApply(
        'doubao',
        [{ kind: 'value', names: ['--effort'], lift: 'never' }],
        '--effort'
      )
    }
  ]
}
