import type { AgentProviderSessionMetadata } from '../../../agent-session/lifecycle/agent-session-resume'
import type {
  AgentSessionOptionCatalog,
  CatalogModel
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { optionCatalogAgent } from '../../../agent-session/options/option-catalog-agent'
import { setBoundedScopeCacheEntry } from '../composer/native-chat-scope-cache'
import type { SessionOptionValue } from '../native-chat-session-options'
import { matchNativeChatCatalogModelId } from './native-chat-session-option-state'

/** The model and effort facts a chip last applied, per terminal or tab. */
export type NativeChatStatusReportMemory = Map<
  string,
  {
    agent: string
    rawModel: string
    resolvedModel: string
    effort: string
    sessionId: string | null
  }
>

/** Fresh facts to report, plus known ones that only describe a model the chip switches to. */
export type NativeChatStatusReport = {
  values: Record<string, SessionOptionValue>
  forNewModel?: Record<string, SessionOptionValue>
}

type ReportedStatus = {
  model?: string
  providerSession?: Partial<Pick<AgentProviderSessionMetadata, 'id' | 'effort'>>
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
  const reportedModel = status?.model
  if (!reportedModel) {
    return null
  }
  const sessionId = status.providerSession?.id ?? null
  const applied = memory.get(scopeKey)
  const sameSession =
    applied === undefined ||
    (applied.agent === agent &&
      (applied.sessionId === sessionId || (applied.sessionId === null && sessionId !== null)))
  const rawModel = JSON.stringify([agent, sessionId, reportedModel.trim()])
  const catalogAgent = optionCatalogAgent(agent)
  const matchOptions = {
    allowUnlisted: agent === 'codex',
    allowUnlistedRoute: catalogAgent === 'claude'
  }
  const matchCatalog = { ...catalog, models: [...models] }
  // OMP reports exact selectors, including models absent from cached discovery.
  const model =
    agent === 'omp'
      ? reportedModel.trim()
      : matchNativeChatCatalogModelId(matchCatalog, reportedModel, {
          ...matchOptions,
          selectedId: sameSession ? selectedModelId : null
        })
  if (!model) {
    return null
  }
  // A respelled report of the same session's last applied model (e.g. dated vs undated) is not a switch.
  const sameUnderlyingModel =
    applied !== undefined &&
    sameSession &&
    (applied.rawModel === rawModel ||
      (agent === 'omp'
        ? reportedModel.trim() === applied.resolvedModel
        : matchNativeChatCatalogModelId(matchCatalog, reportedModel, {
            ...matchOptions,
            selectedId: applied.resolvedModel
          }) === applied.resolvedModel))
  const effort = status.providerSession?.effort
  const effortFact = JSON.stringify([agent, sessionId, effort ?? null])
  // Re-resolve an unchanged report (e.g. once discovery loads) only while the chip still holds what it applied.
  const modelIsNew =
    !sameUnderlyingModel ||
    (applied.resolvedModel !== model &&
      (selectedModelId === undefined || selectedModelId === applied.resolvedModel))
  const effortIsNew = applied?.effort !== effortFact
  if (!modelIsNew && !effortIsNew) {
    return null
  }
  setBoundedScopeCacheEntry(memory, scopeKey, {
    agent,
    rawModel,
    resolvedModel: modelIsNew ? model : applied.resolvedModel,
    effort: effortFact,
    sessionId
  })
  const known = effort !== undefined ? { effort } : undefined
  const fresh = effortIsNew ? known : undefined
  if (modelIsNew) {
    // An unchanged effort describes the model only if the chip switches to it.
    return { values: { model, ...fresh }, ...(known ? { forNewModel: known } : {}) }
  }
  return fresh ? { values: fresh } : null
}
