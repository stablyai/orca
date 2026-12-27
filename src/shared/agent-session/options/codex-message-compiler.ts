import type { AgentSessionExecutionOptions } from './protocol/agent-session-execution-options'
import { decodeStructuredAgentSessionOptionValue } from './selection/structured-agent-session-option-codec'
import {
  effectiveServiceTier,
  STANDARD_SERVICE_TIER
} from './reconciliation/structured-agent-session-effective-tier'
import { KNOWN_EFFORT_LEVELS, strongestEffortLevelUpTo } from './view/effort-level-order'

export const CODEX_MESSAGE_CONTROL_KEYS = [
  'model',
  'effort',
  'serviceTier',
  'personality',
  'interactionMode'
] as const

/** Copied from the bound live owner once; no catalog/session objects cross the writer port. */
export type CodexMessageCompilerInputs = {
  active: AgentSessionExecutionOptions
  activeInput: AgentSessionExecutionOptions
  defaults: AgentSessionExecutionOptions
  models: readonly {
    id: string
    serviceTiers?: readonly string[]
    fastServiceTier?: string
    /** Absent when the model's efforts are unknown. An empty list keeps the pick too, as in Codex. */
    efforts?: readonly string[]
    defaultEffort?: string
  }[]
  listedServiceTiers: readonly string[]
  reportedServiceTier?: string | null
}

export type StructuredMessageSteeringInputs =
  | { kind: 'other' }
  | { kind: 'codex-unavailable' }
  | {
      kind: 'codex'
      compiler: Pick<CodexMessageCompilerInputs, 'active' | 'activeInput' | 'defaults'>
      /** A steer now would cut off the answer the model is writing. */
      writingAnswer?: true
      /** The chat's approval mode is no longer the running turn's, so a steer now would stop that turn. */
      approvalModeDiffers?: true
    }

export function codexServiceTierForFastMode(
  encoded: string,
  fastServiceTier: string | undefined
): string {
  const fastMode = decodeStructuredAgentSessionOptionValue('fastMode', encoded)
  if (typeof fastMode !== 'boolean') {
    throw new Error('codex fast mode must be encoded as true or false')
  }
  return fastMode ? (fastServiceTier ?? 'fast') : STANDARD_SERVICE_TIER
}

/** Codex's own replacement rule, plus the default where Codex would send a level below every listed one. */
function codexEffortToRun(
  effort: string,
  levels: readonly string[],
  defaultEffort: string | undefined
): string | undefined {
  // Models accept 'none' (reasoning off) without listing it.
  if (effort === 'none' || levels.includes(effort)) {
    return effort
  }
  const runsAsDefault = effort === 'ultra' || effort === 'persistent'
  if (!runsAsDefault) {
    if (!KNOWN_EFFORT_LEVELS.includes(effort)) {
      return effort
    }
    const weaker = strongestEffortLevelUpTo(levels, effort)
    if (weaker) {
      return weaker
    }
  }
  return defaultEffort && levels.includes(defaultEffort) ? defaultEffort : undefined
}

export function normalizeCodexMessageOptions(
  input: CodexMessageCompilerInputs,
  supplied: Readonly<Record<string, string>>
): Record<string, string> {
  const options = { ...supplied }
  const model = input.models.find((entry) => entry.id === (options.model ?? input.active.model))
  const tier = options.serviceTier
  if (tier && model?.serviceTiers) {
    options.serviceTier = effectiveServiceTier({
      tier,
      modelTiers: model.serviceTiers,
      listedTiers: input.listedServiceTiers,
      reported: tier === input.reportedServiceTier
    })
  }
  if (options.effort && model?.efforts?.length) {
    const effort = codexEffortToRun(options.effort, model.efforts, model.defaultEffort)
    delete options.effort
    if (effort) {
      options.effort = effort
    }
  }
  return options
}

/** Sparse dispatch compilation and steering use the same data computation. */
export function compileCodexMessageOptions(
  input: CodexMessageCompilerInputs,
  choices: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const compiled: Record<string, string> = {}
  for (const key of CODEX_MESSAGE_CONTROL_KEYS) {
    if (choices[key] !== undefined) {
      compiled[key] = choices[key]
    }
  }
  if (choices.serviceTier === undefined && choices.fastMode !== undefined) {
    const model = input.models.find((entry) => entry.id === (compiled.model ?? input.active.model))
    compiled.serviceTier = codexServiceTierForFastMode(choices.fastMode, model?.fastServiceTier)
  }
  return normalizeCodexMessageOptions(input, compiled)
}

/** Compare retained input choices, without reinterpreting them through a later catalog. */
export function codexMessageInputOptions(
  choices: Readonly<Record<string, string | undefined>>,
  inherited: Readonly<Record<string, string>> = {},
  applied: Readonly<Record<string, string>> = {}
): Readonly<Record<string, string>> {
  const next = { ...inherited }
  for (const key of ['model', 'effort', 'personality', 'serviceTier', 'interactionMode'] as const) {
    if (choices[key] !== undefined) {
      next[key] = choices[key]
    }
  }
  if (choices.serviceTier === STANDARD_SERVICE_TIER && choices.serviceTierInput) {
    next.serviceTier = choices.serviceTierInput
  } else if (choices.serviceTier === undefined && choices.fastMode !== undefined) {
    const legacy = codexServiceTierForFastMode(choices.fastMode, undefined)
    const inheritedTier = inherited.serviceTier
    const tier =
      inheritedTier === 'priority' || inheritedTier === 'fast' ? inheritedTier : applied.serviceTier
    next.serviceTier = legacy === 'fast' && (tier === 'priority' || tier === 'fast') ? tier : legacy
  }
  return next
}

/** The running turn's own settings, for a message whose sender chose none. Null when Plan mode or
 *  the approval mode differs: they decide what the agent may do, so they are never set aside. */
export function codexRunningTurnOptions(
  input: StructuredMessageSteeringInputs,
  options: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | null {
  if (input.kind !== 'codex' || input.approvalModeDiffers) {
    return null
  }
  const { active, activeInput, defaults } = input.compiler
  if (
    ((options ?? defaults).interactionMode ?? 'default') !==
    (activeInput.interactionMode ?? 'default')
  ) {
    return null
  }
  const joined = { ...options, ...activeInput }
  if (activeInput.serviceTier !== undefined) {
    if (
      active.serviceTier === STANDARD_SERVICE_TIER &&
      activeInput.serviceTier !== STANDARD_SERVICE_TIER
    ) {
      joined.serviceTier = STANDARD_SERVICE_TIER
      joined.serviceTierInput = activeInput.serviceTier
    } else {
      delete joined.serviceTierInput
    }
  }
  return joined
}

/** A steer can't override a turn's speed, even when both came from the same saved choice. */
export function codexExecutionTiersDiffer(
  next: AgentSessionExecutionOptions | undefined,
  running: AgentSessionExecutionOptions | undefined
): boolean {
  return (
    next?.serviceTier !== undefined &&
    running?.serviceTier !== undefined &&
    next.serviceTier !== running.serviceTier
  )
}

export function structuredMessageSteeringOptionsDiffer(
  input: StructuredMessageSteeringInputs,
  options: AgentSessionExecutionOptions | undefined
): boolean {
  if (input.kind === 'other') {
    return false
  }
  if (input.kind === 'codex-unavailable') {
    return false
  }
  if (codexExecutionTiersDiffer(options, input.compiler.active)) {
    return true
  }
  const active = input.compiler.activeInput
  const next = codexMessageInputOptions(
    options ?? input.compiler.defaults,
    active,
    input.compiler.active
  )
  return CODEX_MESSAGE_CONTROL_KEYS.some(
    (key) => active[key] !== undefined && next[key] !== undefined && next[key] !== active[key]
  )
}
