import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

const effort: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' }
    ],
    defaultValue: 'high'
  },
  apply: agentChoiceCliApply(
    'sakana',
    [
      { kind: 'value', names: ['--reasoning-effort', '--effort'], lift: 'separate-and-long-equals' }
    ],
    '--reasoning-effort'
  )
}

export const SAKANA_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  discoveredModelsAreAuthoritative: true,
  models: ['fugu-max-v2.0', 'fugu-ultra-v2.0', 'sakana-namazu-v1.0'].map((id) => ({
    id,
    label: id,
    options: [effort]
  })),
  modelApply: agentChoiceCliApply(
    'sakana',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  unknownModelOptions: [effort]
}
