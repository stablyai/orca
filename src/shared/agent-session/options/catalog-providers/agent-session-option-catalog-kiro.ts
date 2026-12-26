import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const KIRO_UNCONFIRMED_EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

// Keep terminal Arguments local to the CLI. Kiro V3 confirms explicit chat picks after switching models.
function kiroFlag(name: string) {
  return agentChoiceCliApply('kiro', [{ kind: 'value', names: [name], lift: 'never' }], name)
}

export const KIRO_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: kiroFlag('--model'),
  unknownModelLaunchOnlyEfforts: KIRO_UNCONFIRMED_EFFORTS.map(({ value }) => value),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: { type: 'select', choices: [], defaultValue: '' },
      apply: kiroFlag('--effort')
    }
  ]
}
