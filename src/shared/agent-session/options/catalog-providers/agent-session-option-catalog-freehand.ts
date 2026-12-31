import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

// Freehand 0.2.2 --effort choices minus `persistent` (long-running mode, not offered for every model).
const FREEHAND_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: ['none', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
      value,
      label: value
    })),
    // Freehand's own config decides the effort when none is sent.
    defaultValue: ''
  },
  apply: agentChoiceCliApply(
    'freehand',
    [{ kind: 'value', names: ['--effort'], lift: 'separate-and-long-equals' }],
    '--effort'
  )
}

export const FREEHAND_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Models come from the user's own Freehand config/gateway; pass the requested id straight through.
  models: [],
  modelApply: agentChoiceCliApply(
    'freehand',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  unknownModelOptions: [FREEHAND_EFFORT]
}
