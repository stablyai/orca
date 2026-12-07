import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

export const FREEHAND_EFFORT_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const FREEHAND_EFFORT_LABELS: Record<(typeof FREEHAND_EFFORT_LEVELS)[number], string> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

const FREEHAND_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: FREEHAND_EFFORT_LEVELS.map((value) => ({
      value,
      label: FREEHAND_EFFORT_LABELS[value]
    })),
    defaultValue: 'high'
  },
  apply: {
    ...agentChoiceCliApply(
      'freehand',
      [
        {
          kind: 'value',
          names: ['--effort'],
          lift: 'separate-and-long-equals',
          recognizes: (value) => FREEHAND_EFFORT_LEVELS.some((level) => level === value)
        }
      ],
      '--effort'
    )
  }
}

export const FREEHAND_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Freehand routes across OpenAI, Anthropic, and custom gateways; admit caller-supplied model IDs.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'freehand',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    )
  },
  unknownModelOptions: [FREEHAND_EFFORT]
}
