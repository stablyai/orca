import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import type { AgentSessionModelCatalogResult } from '../../agent-session-model-catalog-wire'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'

/** Travels beside a model pick: the model the person agreed the agent may also save as its own
 *  default. The host keeps it for one write and never records it with the chat. */
export const AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID = 'agentDefaultModelConsent'

/** Whether the agent saves this row as its default for every new chat and terminal. */
function savesAgentDefault(
  view: Pick<StructuredAgentSessionOptionState, 'catalog'>,
  model: SessionOptionValue | undefined
): boolean {
  return view.catalog?.models.some((row) => row.id === model && row.savesAgentDefault) === true
}

/** The chat's saved model waits for that agreement: the agent has not said it runs it. */
export function agentDefaultModelUnconfirmed(
  view: Pick<StructuredAgentSessionOptionState, 'catalog' | 'record'>
): boolean {
  const { model } = view.record.values
  return model !== undefined && model.source !== 'reported' && savesAgentDefault(view, model.value)
}

/** The model to ask about before this pick; undefined when the pick changes no agent default. */
export function agentDefaultModelPick(
  view: Pick<StructuredAgentSessionOptionState, 'catalog' | 'record'>,
  id: string,
  value: SessionOptionValue
): string | undefined {
  const { model } = view.record.values
  return id === 'model' &&
    typeof value === 'string' &&
    savesAgentDefault(view, value) &&
    !(model?.value === value && model.source === 'reported')
    ? value
    : undefined
}

/** The model a launch would have the agent save as its own default, by the launcher's own list. */
export function agentDefaultLaunchModel(
  catalog: AgentSessionModelCatalogResult | undefined,
  options: Readonly<Record<string, string>> | undefined
): AgentSessionModelOption | undefined {
  return catalog && catalog.origin !== 'unknown'
    ? catalog.models.find((row) => row.id === options?.model && row.savesAgentDefault)
    : undefined
}

/** Whether a picked launch first asks about its model, so its picker waits for the answer. */
export function agentDefaultLaunchAsks(
  catalog: AgentSessionModelCatalogResult | undefined,
  draft: { surface: string; choices: { model?: string } }
): boolean {
  const { model } = draft.choices
  return (
    draft.surface === 'chat' &&
    model !== undefined &&
    agentDefaultLaunchModel(catalog, { model }) !== undefined
  )
}

/** Takes the agreement out of a create's options, so the chat's record never holds it. */
export function withoutAgentDefaultModelConsent<
  T extends { options?: Readonly<Record<string, string>> }
>(params: T): { params: T; consent: string | undefined } {
  const consent = params.options?.[AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]
  if (consent === undefined) {
    return { params, consent }
  }
  const { [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: _consent, ...options } = params.options ?? {}
  return { params: { ...params, options }, consent }
}
