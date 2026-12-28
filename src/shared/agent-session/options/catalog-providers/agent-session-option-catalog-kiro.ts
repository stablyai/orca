import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// Auto chooses a model per prompt and has no effort control.
export const KIRO_AUTO_MODEL = 'auto'

// Only a live session can tell which efforts the next model accepts.
export function kiroModelPickClearsEffort(
  agent: string,
  previousModel: string | null | undefined,
  pick: Readonly<Record<string, string>>
): boolean {
  return (
    agent === 'kiro' &&
    pick.model !== undefined &&
    (pick.model === KIRO_AUTO_MODEL || (pick.model !== previousModel && pick.effort === undefined))
  )
}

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
