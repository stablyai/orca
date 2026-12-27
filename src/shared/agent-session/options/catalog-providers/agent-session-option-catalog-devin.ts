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

export type DevinModelModifier = '-lightning' | '-fast' | '-priority' | '-1m'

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
  `^(.+)-(${DEVIN_EFFORT_LEVELS.join('|')})(-lightning|-fast|-priority|-1m)?$`
)

export type ParsedDevinEffortModelId = {
  base: string
  effort: DevinEffortLevel
  modifier?: DevinModelModifier
}

/** Splits a non-fusion Devin CLI model id carrying a trailing effort (and optional speed/context) suffix. */
export function parseDevinEffortModelId(modelId: string): ParsedDevinEffortModelId | null {
  if (modelId.includes('-sidekick-')) {
    return null
  }
  const match = DEVIN_EFFORT_MODEL_SUFFIX.exec(modelId)
  if (!match) {
    return null
  }
  const base = match[1]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: regex only matches DEVIN_EFFORT_LEVELS.
  const effort = match[2] as DevinEffortLevel
  const modifier =
    match[3] === '-lightning' ||
    match[3] === '-fast' ||
    match[3] === '-priority' ||
    match[3] === '-1m'
      ? match[3]
      : undefined
  return { base, effort, ...(modifier ? { modifier } : {}) }
}

function composeSingleDevinModel(modelId: string, effort: string): string {
  const parsed = parseDevinEffortModelId(modelId)
  if (parsed) {
    return `${parsed.base}-${effort}${parsed.modifier ?? ''}`
  }
  if (modelId.endsWith('-1m') && modelId.length > 3) {
    return `${modelId.slice(0, -3)}-${effort}-1m`
  }
  return `${modelId}-${effort}`
}

/** Devin CLI encodes reasoning effort in `--model <base>-<effort>` (no separate `--effort` flag). */
export function composeDevinLaunchModel(modelId: string, effort: unknown): string {
  if (typeof effort !== 'string' || !effort) {
    return modelId
  }
  const sidekickIndex = modelId.indexOf('-sidekick-')
  if (sidekickIndex > 0) {
    return `${composeSingleDevinModel(modelId.slice(0, sidekickIndex), effort)}${modelId.slice(sidekickIndex)}`
  }
  return composeSingleDevinModel(modelId, effort)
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
