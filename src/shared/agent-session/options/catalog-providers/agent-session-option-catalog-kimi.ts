import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const KIMI_EFFORT_ENV = 'KIMI_MODEL_THINKING_EFFORT'

const KIMI_EFFORT_CHOICES = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

// Why: terminal launches need Kimi's CLI inputs; Kimi chats keep applying picks over ACP.
export const KIMI_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Kimi model aliases come from the user's login and config.toml; ACP discovery lists them.
  models: [],
  modelApply: agentChoiceCliApply(
    'kimi',
    [{ kind: 'value', names: ['-m', '--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: KIMI_EFFORT_CHOICES,
        // Kimi's own config decides the level when none is sent.
        defaultValue: ''
      },
      apply: {
        // Kimi has no effort flag and exits on an unknown one; this variable forces it per process.
        launchArgs: () => [],
        launchEnv: (value) => ({ [KIMI_EFFORT_ENV]: String(value) })
      }
    }
  ]
}
