import type { AgentSessionStatusSummary } from '../../agent-session-wire'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import type { TrackedNativeChatSessionOption } from '../../../native-chat/input/session-options/native-chat-session-option-state'

/** Independent host-held values need no model parent. Mutate the record in place so session identity stays stable across picker fences. */
export type StructuredAgentSessionOptionRecord = {
  agent: AgentType
  values: Record<string, TrackedNativeChatSessionOption>
}

const ANSWERED_VALUE_IDS = [
  'model',
  'effort',
  'ultracode',
  'fastMode',
  'serviceTier',
  'interactionMode'
] as const

export function createStructuredAgentSessionOptionRecord(
  agent: AgentType
): StructuredAgentSessionOptionRecord {
  return { agent, values: {} }
}

export function cloneStructuredAgentSessionOptionRecord(
  record: StructuredAgentSessionOptionRecord
): StructuredAgentSessionOptionRecord {
  return {
    agent: record.agent,
    values: Object.fromEntries(
      Object.entries(record.values).map(([id, tracked]) => [id, { ...tracked }])
    )
  }
}

/** The chat's model id, its own or (with `any`) one a catalog supplied in its place. */
export function structuredAgentSessionModelId(
  record: StructuredAgentSessionOptionRecord,
  provenance: 'own' | 'any'
): string | null {
  const tracked = record.values.model
  return typeof tracked?.value === 'string' &&
    (provenance === 'any' || tracked.source !== 'default')
    ? tracked.value
    : null
}

/** A value the chat holds as its own; a catalog default only fills the picker in. */
export function structuredAgentSessionOwnValue(
  record: StructuredAgentSessionOptionRecord,
  id: string
): string | undefined {
  const tracked = record.values[id]
  return tracked?.source !== 'default' && typeof tracked?.value === 'string' && tracked.value
    ? tracked.value
    : undefined
}

/** A complete answer replaces each value it speaks for; one naming no model leaves the model. */
export function replaceStructuredAgentSessionAnsweredValues(
  record: StructuredAgentSessionOptionRecord,
  answered: Readonly<Partial<Record<(typeof ANSWERED_VALUE_IDS)[number], SessionOptionValue>>>,
  sourceFor: (id: string) => TrackedNativeChatSessionOption['source'],
  replaceUnknownModel = false
): void {
  for (const id of ANSWERED_VALUE_IDS) {
    const value = answered[id]
    if (value !== undefined) {
      record.values[id] = { value, source: sourceFor(id) }
    } else if (id !== 'model' || replaceUnknownModel) {
      delete record.values[id]
    }
  }
}

/** The host status's option values as one stamp: another device's pick moves it, so options re-read. */
export function structuredAgentSessionOptionStamp(
  summary:
    | Pick<
        AgentSessionStatusSummary,
        | 'model'
        | 'savedModel'
        | 'fallbackModel'
        | 'steering'
        | 'permissionMode'
        | 'effort'
        | 'ultracode'
        | 'fastMode'
        | 'serviceTier'
        | 'interactionMode'
      >
    | undefined
): string {
  return [
    // The saved pick, not the display model, so a stale reported model cannot hide another device's change.
    summary?.savedModel ?? summary?.model,
    summary?.fallbackModel,
    summary?.steering,
    summary?.permissionMode,
    summary?.effort,
    summary?.ultracode,
    summary?.fastMode,
    summary?.serviceTier,
    summary?.interactionMode
  ]
    .map((value) => value ?? '')
    .join('|')
}
