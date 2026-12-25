import type { AgentSessionExecutionOptions } from './protocol/agent-session-execution-options'
import { decodeStructuredAgentSessionOptionValue } from './selection/structured-agent-session-option-codec'
import {
  effectiveServiceTier,
  STANDARD_SERVICE_TIER
} from './reconciliation/structured-agent-session-effective-tier'
import { rank } from './reconciliation/structured-agent-session-effective-effort'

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
    efforts?: readonly string[]
    serviceTiers?: readonly string[]
    fastServiceTier?: string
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

/** Reconcile an effort against a model's listed levels; unknown listings keep the value. Codex
 *  takes the nearest listed level at or below the saved pick (its floor when the pick sits below
 *  the whole list), and a pick no listed level can represent is dropped rather than sent
 *  verbatim for the API to reject again. */
export function effectiveCodexEffort(
  effort: string | undefined,
  efforts: readonly string[] | undefined
): string | undefined {
  if (!effort || !efforts?.length || efforts.includes(effort)) {
    return effort
  }
  if (rank(effort) === -1) {
    // An unrankable pick a ranked catalog cannot represent: drop it.
    return undefined
  }
  const ranked = efforts.filter((level) => rank(level) !== -1)
  if (ranked.length === 0) {
    // Only unranked names listed: opaque catalogs keep opaque picks.
    return effort
  }
  const below = ranked.filter((level) => rank(level) < rank(effort))
  if (below.length === 0) {
    return ranked.sort((a, b) => rank(a) - rank(b))[0]
  }
  return below.sort((a, b) => rank(b) - rank(a))[0]
}

export function normalizeCodexMessageOptions(
  input: CodexMessageCompilerInputs,
  supplied: Readonly<Record<string, string>>
): Record<string, string> {
  const options = { ...supplied }
  const model = input.models.find((entry) => entry.id === (options.model ?? input.active.model))
  const effort = effectiveCodexEffort(options.effort, model?.efforts)
  if (effort !== undefined) {
    options.effort = effort
  } else {
    delete options.effort
  }
  const tier = options.serviceTier
  if (tier && model?.serviceTiers) {
    options.serviceTier = effectiveServiceTier({
      tier,
      modelTiers: model.serviceTiers,
      listedTiers: input.listedServiceTiers,
      reported: tier === input.reportedServiceTier
    })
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
  if (choices.serviceTier === undefined && choices.fastMode !== undefined) {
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
  const { activeInput, defaults } = input.compiler
  return ((options ?? defaults).interactionMode ?? 'default') ===
    (activeInput.interactionMode ?? 'default')
    ? { ...options, ...activeInput }
    : null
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
  return CODEX_MESSAGE_CONTROL_KEYS.some(
    (key) => active[key] !== undefined && next[key] !== undefined && next[key] !== active[key]
  )
}
