import type { AgentSessionExecutionOptions } from './protocol/agent-session-execution-options'
import { decodeStructuredAgentSessionOptionValue } from './selection/structured-agent-session-option-codec'
import {
  effectiveServiceTier,
  STANDARD_SERVICE_TIER
} from './reconciliation/structured-agent-session-effective-tier'
import {
  effectiveCyberAccessProgram,
  STANDARD_CYBER_ACCESS_PROGRAM
} from './reconciliation/structured-agent-session-effective-cyber-access-program'
import { KNOWN_EFFORT_LEVELS, strongestEffortLevelUpTo } from './view/effort-level-order'

export const CODEX_MESSAGE_CONTROL_KEYS = [
  'model',
  'effort',
  'serviceTier',
  'cyberAccessProgram',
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
    /** Authorized non-standard cyber access programs; empty means standard-only, absent means unknown. */
    cyberAccessPrograms?: readonly string[]
    /** Absent when the model's efforts are unknown. An empty list keeps the pick too, as in Codex. */
    efforts?: readonly string[]
    defaultEffort?: string
  }[]
  listedServiceTiers: readonly string[]
  reportedServiceTier?: string | null
  /** True when Codex config enables Daybreak globally, requiring explicit `standard` on models without Daybreak. */
  configuredDaybreak?: boolean
}

export type StructuredMessageSteeringInputs =
  | { kind: 'other' }
  | { kind: 'codex-unavailable' }
  | {
      kind: 'codex'
      compiler: Pick<CodexMessageCompilerInputs, 'active' | 'activeInput' | 'defaults'> &
        Partial<Pick<CodexMessageCompilerInputs, 'models' | 'configuredDaybreak'>>
      /** A steer now would cut off the answer the model is writing. */
      writingAnswer?: true
      /** When the model's latest sleep ends, or ended. */
      sleepingUntil?: number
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
export function codexEffortToRun(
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
  const cyberProgram = options.cyberAccessProgram
  if (cyberProgram && model?.cyberAccessPrograms !== undefined) {
    options.cyberAccessProgram = effectiveCyberAccessProgram({
      program: cyberProgram,
      modelPrograms: model.cyberAccessPrograms
    })
  } else if (
    cyberProgram === undefined &&
    input.configuredDaybreak === true &&
    model?.cyberAccessPrograms !== undefined &&
    model.cyberAccessPrograms.length === 0
  ) {
    options.cyberAccessProgram = STANDARD_CYBER_ACCESS_PROGRAM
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
  for (const key of [
    'model',
    'effort',
    'personality',
    'serviceTier',
    'cyberAccessProgram',
    'interactionMode'
  ] as const) {
    if (choices[key] !== undefined) {
      next[key] = choices[key]
    }
  }
  if (choices.serviceTier === undefined && choices.fastMode !== undefined) {
    const legacy = codexServiceTierForFastMode(choices.fastMode, undefined)
    const inheritedTier = inherited.serviceTier
    const tier =
      inheritedTier === 'priority' || inheritedTier === 'fast' ? inheritedTier : applied.serviceTier
    next.serviceTier = legacy === 'fast' && (tier === 'priority' || tier === 'fast') ? tier : legacy
  }
  return next
}

function effectiveSteeringCyberAccessProgram(
  compiler: Pick<CodexMessageCompilerInputs, 'active' | 'activeInput' | 'defaults'> &
    Partial<Pick<CodexMessageCompilerInputs, 'models' | 'configuredDaybreak'>>,
  choices: Readonly<Record<string, string | undefined>>
): string | undefined {
  const modelId = choices.model ?? compiler.active.model ?? compiler.activeInput.model
  const model = compiler.models?.find((entry) => entry.id === modelId)
  const program = choices.cyberAccessProgram
  if (program !== undefined) {
    return model?.cyberAccessPrograms !== undefined
      ? effectiveCyberAccessProgram({ program, modelPrograms: model.cyberAccessPrograms })
      : program
  }
  if (
    compiler.configuredDaybreak === true &&
    model?.cyberAccessPrograms !== undefined &&
    model.cyberAccessPrograms.length === 0
  ) {
    return STANDARD_CYBER_ACCESS_PROGRAM
  }
  return undefined
}

/** The running turn's own settings, for a message whose sender chose none. Null when Plan mode,
 *  approval mode, or cyber access program differs: they decide what the agent may do, so they are never set aside. */
export function codexRunningTurnOptions(
  input: StructuredMessageSteeringInputs,
  options: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | null {
  if (input.kind !== 'codex' || input.approvalModeDiffers) {
    return null
  }
  const { activeInput, defaults } = input.compiler
  const requested = options ?? defaults
  const activeProgram = effectiveSteeringCyberAccessProgram(input.compiler, activeInput)
  const requestedProgram =
    requested.cyberAccessProgram !== undefined
      ? effectiveSteeringCyberAccessProgram(input.compiler, requested)
      : undefined
  if (
    (requested.interactionMode ?? 'default') !== (activeInput.interactionMode ?? 'default') ||
    (requestedProgram !== undefined && requestedProgram !== activeProgram)
  ) {
    return null
  }
  return { ...options, ...activeInput }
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
  const active = input.compiler.activeInput
  const next = codexMessageInputOptions(
    options ?? input.compiler.defaults,
    active,
    input.compiler.active
  )
  const activeProgram = effectiveSteeringCyberAccessProgram(input.compiler, active)
  const nextProgram = effectiveSteeringCyberAccessProgram(input.compiler, next)
  return CODEX_MESSAGE_CONTROL_KEYS.some((key) =>
    key === 'cyberAccessProgram'
      ? nextProgram !== undefined && nextProgram !== activeProgram
      : active[key] !== undefined && next[key] !== undefined && next[key] !== active[key]
  )
}
