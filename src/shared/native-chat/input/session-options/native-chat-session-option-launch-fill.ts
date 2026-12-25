import type { AgentSessionOptionCatalog } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { decodeCatalogOptionValue } from '../../../agent-session/options/selection/structured-agent-session-option-codec'
import type { SessionOptionValue } from '../native-chat-session-options'
import {
  isFlipOnlyMidSession,
  type NativeChatSessionOptionRecord,
  type TrackedNativeChatSessionOption
} from './native-chat-session-option-state'
import { nativeChatAppliedSessionOptionRecord } from './native-chat-session-option-cache'

/** Fills the options the chat holds no value for with those its agent was launched with; reported
 *  and picked values stay. Returns whether the record changed. */
export function fillNativeChatLaunchSessionOptionGaps(
  record: NativeChatSessionOptionRecord,
  catalog: AgentSessionOptionCatalog,
  values: Readonly<Record<string, SessionOptionValue>>,
  /** Moves values held while the model was unknown onto the record's model. */
  adoptValuesWithoutModel: () => void
): boolean {
  const options = [
    ...catalog.models.flatMap((model) => model.options),
    ...(catalog.unknownModelOptions ?? [])
  ]
  const fillable: Record<string, SessionOptionValue> = {}
  for (const [id, raw] of Object.entries(values)) {
    const option = options.find((candidate) => candidate.id === id)
    // A toggle flips from what the chat believes is on, so an unconfirmed launch value must not become its baseline.
    if (option && isFlipOnlyMidSession(option.apply.midSession)) {
      continue
    }
    // Launch argv carries booleans as text.
    const value = option ? decodeCatalogOptionValue(option.kind, raw) : raw
    if (value !== undefined) {
      fillable[id] = value
    }
  }
  const applied = nativeChatAppliedSessionOptionRecord(record.agent, fillable)
  if (!applied) {
    return false
  }
  const before = JSON.stringify(record)
  if (!record.model && applied.model) {
    record.model = { ...applied.model }
  }
  // A value picked before the model was known moves onto it first, so the launch value cannot shadow it.
  adoptValuesWithoutModel()
  for (const [modelId, modelValues] of Object.entries(applied.valuesByModel)) {
    record.valuesByModel[modelId] = withGapsFilled(record.valuesByModel[modelId], modelValues)
  }
  if (applied.valuesWithoutModel) {
    record.valuesWithoutModel = withGapsFilled(
      record.valuesWithoutModel,
      applied.valuesWithoutModel
    )
  }
  adoptValuesWithoutModel()
  return JSON.stringify(record) !== before
}

function withGapsFilled(
  tracked: Record<string, TrackedNativeChatSessionOption> | undefined,
  applied: Record<string, TrackedNativeChatSessionOption>
): Record<string, TrackedNativeChatSessionOption> {
  const gaps = Object.entries(applied).filter(([id]) => tracked?.[id] === undefined)
  // Same object when nothing is missing: a model pick in flight compares the bucket by identity.
  return tracked && gaps.length === 0
    ? tracked
    : { ...tracked, ...Object.fromEntries(gaps.map(([id, value]) => [id, { ...value }])) }
}
