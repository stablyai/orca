import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// The CLI accepts these levels. ACP supplies the subset available for each model.
const QODER_EFFORT_CHOICES = [
  { value: 'auto', label: 'Auto' },
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

function createQoderLaunchOptionCatalog(agent: 'qoder' | 'qoder-cn'): AgentSessionOptionCatalog {
  return {
    supportsWorkerLaunchPreferences: true,
    models: [],
    modelApply: agentChoiceCliApply(
      agent,
      [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
      '--model'
    ),
    unknownModelOptions: [
      {
        id: 'effort',
        label: 'Reasoning effort',
        category: 'thought_level',
        kind: { type: 'select', choices: QODER_EFFORT_CHOICES, defaultValue: '' },
        apply: agentChoiceCliApply(
          agent,
          [
            {
              kind: 'value',
              names: ['--reasoning-effort'],
              lift: 'separate-and-long-equals',
              recognizes: (value) => QODER_EFFORT_CHOICES.some((choice) => choice.value === value)
            }
          ],
          '--reasoning-effort'
        )
      }
    ]
  }
}

export const QODER_CN_LAUNCH_OPTION_CATALOG = createQoderLaunchOptionCatalog('qoder-cn')
export const QODER_LAUNCH_OPTION_CATALOG = createQoderLaunchOptionCatalog('qoder')
