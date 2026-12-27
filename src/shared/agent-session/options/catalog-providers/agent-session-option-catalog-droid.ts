import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const DROID_EFFORT_LEVELS = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

const DROID_EFFORT_LABELS: Record<(typeof DROID_EFFORT_LEVELS)[number], string> = {
  off: 'Off',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

export const isDroidEffortLevel = (value: string): boolean =>
  DROID_EFFORT_LEVELS.some((level) => level === value)

// Droid models vary by account and BYOK config; live sessions supply rows while this
// launch catalog exposes Settings > Agents pickers, worker-start, and CLI flags.
export const DROID_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'droid',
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
        choices: DROID_EFFORT_LEVELS.map((value) => ({
          value,
          label: DROID_EFFORT_LABELS[value]
        })),
        // Droid's own settings.json decides effort when none is requested.
        defaultValue: ''
      },
      // Interactive `droid` reserves `-r` for `--resume`, so only lift the long flag.
      apply: agentChoiceCliApply(
        'droid',
        [
          {
            kind: 'value',
            names: ['--reasoning-effort'],
            lift: 'separate-and-long-equals',
            recognizes: isDroidEffortLevel
          }
        ],
        '--reasoning-effort'
      )
    }
  ]
}
