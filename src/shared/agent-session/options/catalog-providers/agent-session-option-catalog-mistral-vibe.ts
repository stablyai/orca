import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

function vibeFlag(name: string) {
  return agentChoiceCliApply(
    'mistral-vibe',
    [{ kind: 'value', names: [name], lift: 'separate-and-long-equals' }],
    name
  )
}

export const MISTRAL_VIBE_LAUNCH_OPTIONS: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  validatesWorkerEffortFromListing: true,
  models: [],
  modelApply: vibeFlag('--model'),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Thinking',
      category: 'thought_level',
      kind: { type: 'select', choices: [], defaultValue: '' },
      apply: vibeFlag('--thinking')
    }
  ]
}
