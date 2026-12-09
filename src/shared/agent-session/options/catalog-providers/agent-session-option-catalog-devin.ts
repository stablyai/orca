import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const DEVIN_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export type DevinEffortLevel = (typeof DEVIN_EFFORT_LEVELS)[number]

const DEVIN_EFFORT_LABELS: Record<DevinEffortLevel, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

const DEVIN_EFFORT_MODEL_SUFFIX = new RegExp(
  `^(.+)-(${DEVIN_EFFORT_LEVELS.join('|')})(-lightning|-fast)?$`
)

export type ParsedDevinEffortModelId = {
  base: string
  effort: DevinEffortLevel
  speed?: '-lightning' | '-fast'
}

/** Splits a Devin CLI model id carrying a trailing effort (and optional speed) suffix. */
export function parseDevinEffortModelId(modelId: string): ParsedDevinEffortModelId | null {
  const match = DEVIN_EFFORT_MODEL_SUFFIX.exec(modelId)
  if (!match) {
    return null
  }
  const base = match[1]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: regex only matches DEVIN_EFFORT_LEVELS.
  const effort = match[2] as DevinEffortLevel
  const speed = match[3] === '-lightning' || match[3] === '-fast' ? match[3] : undefined
  return { base, effort, ...(speed ? { speed } : {}) }
}

/** Devin CLI encodes reasoning effort in `--model <base>-<effort>` (no separate `--effort` flag). */
export function composeDevinLaunchModel(modelId: string, effort: unknown): string {
  if (typeof effort !== 'string' || !effort) {
    return modelId
  }
  const parsed = parseDevinEffortModelId(modelId)
  if (parsed) {
    return `${parsed.base}-${effort}${parsed.speed ?? ''}`
  }
  return `${modelId}-${effort}`
}

// Devin models are account-scoped (ACP discovery lists family representatives while the CLI accepts
// `--model <uid>` variants with effort encoded as a suffix).
export const DEVIN_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'devin',
      [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
      '--model'
    ),
    midSession: { kind: 'command', build: (value) => `/model ${String(value)}` }
  },
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: DEVIN_EFFORT_LEVELS.map((value) => ({
          value,
          label: DEVIN_EFFORT_LABELS[value]
        })),
        // Devin's own config decides the level when none is requested.
        defaultValue: ''
      },
      apply: { composedIntoModel: true }
    }
  ],
  composeModelValue: (modelId, values) => composeDevinLaunchModel(modelId, values.effort)
}
