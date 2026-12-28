import { normalizeOptionalField } from '../agent-status/contracts/agent-status-field-normalization'
import { stripTerminalControl } from '../terminal/protocol/escape/terminal-control-stripping'
import { programStatusDisplayText, type ProgramStatusFacet } from './facet'

/** A hook or script asked for the person on this pane. It sits beside the agent's state and never decides it. */
export type UserAttention = {
  label?: string
  /** When it was asked (ms); a newer ask replaces an older one and alerts again. */
  at: number
}

const USER_ATTENTION_LABEL_MAX_LENGTH = 120

/** Admit a mark from the CLI, IPC or an untrusted wire; anything malformed is dropped whole. */
export function normalizeUserAttention(value: unknown): UserAttention | undefined {
  if (typeof value !== 'object' || value === null || !('at' in value)) {
    return undefined
  }
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) {
    return undefined
  }
  // It is printed to terminals too, so it may carry no escape or invisible formatting.
  const label =
    'label' in value && typeof value.label === 'string'
      ? normalizeOptionalField(
          programStatusDisplayText(stripTerminalControl(value.label)),
          USER_ATTENTION_LABEL_MAX_LENGTH
        )
      : undefined
  return { ...(label ? { label } : {}), at: value.at }
}

export function userAttentionsEqual(a?: UserAttention, b?: UserAttention): boolean {
  return a?.at === b?.at && a?.label === b?.label
}

export function userAttentionLine(attention: UserAttention): string {
  return attention.label ?? 'Asked for you'
}

/** What a pane's row carries beside its state; every copy of a row takes both or loses one. */
export type PaneRowFacets = { programStatus?: ProgramStatusFacet; userAttention?: UserAttention }

export function pickPaneRowFacets(row: PaneRowFacets): PaneRowFacets {
  return {
    ...(row.programStatus ? { programStatus: row.programStatus } : {}),
    ...(row.userAttention ? { userAttention: row.userAttention } : {})
  }
}
