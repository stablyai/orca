import { describe, expect, it } from 'vitest'
import type {
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent
} from '../../agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from './structured-agent-session-reducer'

const cursor = { epoch: 'epoch-1', sequence: 5 }
const previous = { id: 'resp-old', text: 'Tell me about bananas' }
const latest = { id: 'resp-new', text: 'Tell me about oranges' }

const detached: StructuredAgentSessionState = {
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  epoch: 'epoch-1',
  cursor,
  fence: 1,
  status: 'ready',
  promptSuggestion: previous
}

function batch(promptSuggestion?: AgentSessionPromptSuggestion | null): AgentSessionSubscribeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal empty batch frame.
  return {
    type: 'batch',
    sessionId: 'session-1',
    batch: { cursor, items: [], removedItemIds: [], submissions: [] },
    fence: 1,
    hostNow: 1,
    ...(promptSuggestion !== undefined ? { promptSuggestion } : {})
  } as AgentSessionSubscribeEvent
}

describe('prompt suggestion across a reopened subscription', () => {
  it('drops the suggestion a detached reader kept, then shows the one the host restates', () => {
    const opened = reduceStructuredAgentSession(
      detached,
      { type: 'event', event: batch(), opensSubscription: true },
      1
    )
    expect(opened.promptSuggestion).toBeNull()

    const restated = reduceStructuredAgentSession(
      opened,
      { type: 'event', event: batch(latest) },
      2
    )
    expect(restated.promptSuggestion).toEqual(latest)
  })
})
