import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

// `empryo --effort`; a level the model lacks is refused by Empryo, which keeps its own default.
const EMPRYO_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
    defaultValue: ''
  },
  apply: {
    ...agentChoiceCliApply(
      'empryo',
      [{ kind: 'value', names: ['--effort'], lift: 'separate-and-long-equals' }],
      '--effort'
    )
  }
}

export const EMPRYO_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Models are `provider/model` ids from the user's own keys and plans: seed no picker; worker-start passes --model.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'empryo',
      [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
      '--model'
    )
  },
  unknownModelOptions: [EMPRYO_EFFORT]
}
