import type { AgentProviderSessionMetadata } from '../../../agent-session/lifecycle/agent-session-resume'
import type {
  AgentSessionOptionCatalog,
  CatalogModel
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  listedModelDescribing,
  withResolvedModelIds
} from '../../../agent-session/options/model-catalog/structured-agent-session-listed-model'
import { optionCatalogAgent } from '../../../agent-session/options/option-catalog-agent'
import { setBoundedScopeCacheEntry } from '../composer/native-chat-scope-cache'
import type { SessionOptionValue } from '../native-chat-session-options'
import { nativeChatListlessModellessOptions } from './native-chat-session-option-values-without-model'
import { matchNativeChatCatalogModelId } from './native-chat-session-option-state'

/** The model and effort facts a chip last applied, per terminal or tab. */
export type NativeChatStatusReportMemory = Map<string, AppliedStatus>

type AppliedStatus = {
  agent: string
  rawModel: string
  resolvedModel: string
  effort: string
  effortApplied: boolean
  sessionId: string | null
}

function modelOffersEffort(
  models: readonly CatalogModel[],
  modelId: string,
  effort: string | undefined
): boolean {
  if (effort === undefined) {
    return false
  }
  const kind = listedModelDescribing(models, undefined, modelId)?.options.find(
    (option) => option.id === 'effort'
  )?.kind
  return kind?.type === 'select' && kind.choices.some((choice) => choice.value === effort)
}

/** An unlisted id the agent names is the row that runs it, unless the chat already runs that id. */
function matchReportedModel(
  catalog: AgentSessionOptionCatalog,
  reported: string,
  options: NonNullable<Parameters<typeof matchNativeChatCatalogModelId>[2]>
): string | null {
  const matched = matchNativeChatCatalogModelId(
    { ...catalog, models: withResolvedModelIds(catalog.models) },
    reported,
    options
  )
  const row = matched ? listedModelDescribing(catalog.models, undefined, matched) : undefined
  if (!matched || !row || row.id === matched || matched === options.selectedId) {
    return matched
  }
  const selected = catalog.models.find((model) => model.id === options.selectedId)
  return selected?.resolvedModel === matched ? selected.id : row.id
}

/** Fresh facts to report, plus known ones that only describe a model the chip switches to. */
export type NativeChatStatusReport = {
  values: Record<string, SessionOptionValue>
  forNewModel?: Record<string, SessionOptionValue>
}

type ReportedStatus = {
  model?: string | null
  providerSession?: Partial<Pick<AgentProviderSessionMetadata, 'id' | 'effort'>>
}

/** A model-less catalog that opts in (Muse) reports its model-independent effort on its own. */
function takeModelLessEffortReport(
  memory: NativeChatStatusReportMemory,
  scopeKey: string,
  agent: string,
  catalog: AgentSessionOptionCatalog,
  sessionId: string | null,
  effort: string | undefined
): NativeChatStatusReport | null {
  const option = nativeChatListlessModellessOptions(catalog).find(
    (candidate) =>
      candidate.id === 'effort' &&
      candidate.kind.type === 'select' &&
      candidate.kind.choices.some((choice) => choice.value === effort)
  )
  if (!effort || !option) {
    return null
  }
  const effortFact = JSON.stringify([agent, sessionId, effort])
  if (memory.get(scopeKey)?.effort === effortFact) {
    return null
  }
  setBoundedScopeCacheEntry(memory, scopeKey, {
    agent,
    rawModel: '',
    resolvedModel: '',
    effort: effortFact,
    effortApplied: true,
    sessionId
  })
  return { values: { [option.id]: effort } }
}

/** What to report and remember for a named model, or null for nothing new. A null report is only remembered. */
function decideStatusReport(facts: {
  applied: AppliedStatus | undefined
  model: string
  /** A respelled report (dated vs undated) of the same session's applied model is not a switch. */
  namesAppliedModel: boolean
  chipStillOnApplied: boolean
  effort: string | undefined
  effortFact: string
  models: readonly CatalogModel[]
}):
  | (Pick<AppliedStatus, 'resolvedModel' | 'effortApplied'> & {
      report: NativeChatStatusReport | null
    })
  | null {
  const { applied, model, chipStillOnApplied, effort } = facts
  // An unchanged name may resolve anew (e.g. once discovery loads): follow it only if nobody picked since.
  const keepsModel =
    applied !== undefined &&
    facts.namesAppliedModel &&
    (applied.resolvedModel === model || !chipStillOnApplied)
  const resolvedModel = keepsModel ? applied.resolvedModel : model
  const effortOffered = modelOffersEffort(facts.models, resolvedModel, effort)
  const effortIsNew = applied?.effort !== facts.effortFact
  const known = effort === undefined ? undefined : { effort }
  const remember = { resolvedModel, effortApplied: !known || effortOffered }
  if (!keepsModel) {
    // An unchanged effort describes the model only if the chip switches to it.
    const values = { model, ...(effortIsNew ? known : undefined) }
    return { ...remember, report: { values, ...(known ? { forNewModel: known } : {}) } }
  }
  if (effortIsNew) {
    return { ...remember, report: known ? { values: known } : null }
  }
  if (known && effortOffered && !applied.effortApplied && chipStillOnApplied) {
    return { ...remember, report: { values: {}, forNewModel: known } }
  }
  return null
}

/** What a terminal agent's status says its session runs: its model and live effort. Desktop and
 *  phone chips both read it. Model and effort are separate facts reported only when they change:
 *  hooks name Claude's model only at SessionStart and its Stop read but its effort on every tool
 *  hook, so resending an unchanged one would revert a newer pick. A new agent session reports both
 *  afresh. The chip checks each value against the model it lands on. */
export function takeNativeChatStatusReport(
  memory: NativeChatStatusReportMemory,
  scopeKey: string,
  agent: string,
  catalog: AgentSessionOptionCatalog,
  models: readonly CatalogModel[],
  status: ReportedStatus | undefined,
  selectedModelId?: string | null
): NativeChatStatusReport | null {
  const reportedModel = status?.model?.trim()
  const sessionId = status?.providerSession?.id ?? null
  const effort = status?.providerSession?.effort
  if (!reportedModel) {
    return takeModelLessEffortReport(memory, scopeKey, agent, catalog, sessionId, effort)
  }
  const applied = memory.get(scopeKey)
  const sameSession =
    applied === undefined ||
    (applied.agent === agent &&
      (applied.sessionId === sessionId || (applied.sessionId === null && sessionId !== null)))
  const matchCatalog = { ...catalog, models: [...models] }
  const resolveReportedModel = (selectedId: string | null | undefined): string | null =>
    // OMP reports exact selectors, including models absent from cached discovery.
    agent === 'omp'
      ? reportedModel
      : matchReportedModel(matchCatalog, reportedModel, {
          allowUnlisted: agent === 'codex',
          allowUnlistedRoute: optionCatalogAgent(agent) === 'claude',
          selectedId
        })
  const model = resolveReportedModel(sameSession ? selectedModelId : null)
  if (!model) {
    return null
  }
  const rawModel = JSON.stringify([agent, sessionId, reportedModel])
  const effortFact = JSON.stringify([agent, sessionId, effort ?? null])
  const decision = decideStatusReport({
    applied,
    model,
    namesAppliedModel:
      applied !== undefined &&
      sameSession &&
      (applied.rawModel === rawModel ||
        resolveReportedModel(applied.resolvedModel) === applied.resolvedModel),
    chipStillOnApplied:
      applied !== undefined &&
      (selectedModelId === undefined || selectedModelId === applied.resolvedModel),
    effort,
    effortFact,
    models
  })
  if (!decision) {
    return null
  }
  setBoundedScopeCacheEntry(memory, scopeKey, {
    agent,
    rawModel,
    resolvedModel: decision.resolvedModel,
    effort: effortFact,
    effortApplied: decision.effortApplied,
    sessionId
  })
  return decision.report
}
