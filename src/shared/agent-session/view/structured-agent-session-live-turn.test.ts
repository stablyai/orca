import { expect, it } from 'vitest'
import type { AgentSessionLatestTurn, AgentSessionSubscribeEvent } from '../agent-session-wire'
import {
  actionablePromptIdsAfterStructuredAgentSessionBatch,
  goalContinuesAfterStructuredAgentSessionBatch,
  restatesStructuredAgentSessionHostWork,
  latestTurnAfterStructuredAgentSessionBatch
} from './structured-agent-session-live-turn'

it('keeps the host facts a streaming window restates unchanged, so views memoized on them hold', () => {
  const latestTurn: AgentSessionLatestTurn = {
    itemId: 'turn',
    observedAt: 1,
    turn: { turnId: 't', state: 'running' }
  }
  const actionablePromptIds = ['prompt']
  const restated: Extract<AgentSessionSubscribeEvent, { type: 'batch' }> = {
    type: 'batch',
    sessionId: 's',
    // Decoded from the wire, so every window carries new objects with the same values.
    latestTurn: structuredClone(latestTurn),
    actionablePromptIds: structuredClone(actionablePromptIds),
    batch: {
      cursor: { epoch: 'e', sequence: 1 },
      items: [],
      removedItemIds: ['gone'],
      submissions: []
    }
  }
  expect(latestTurnAfterStructuredAgentSessionBatch(latestTurn, restated)).toBe(latestTurn)
  expect(actionablePromptIdsAfterStructuredAgentSessionBatch(actionablePromptIds, restated)).toBe(
    actionablePromptIds
  )
})

it('restates goal continuation with the rest of the host work facts', () => {
  const event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }> = {
    type: 'batch',
    sessionId: 's',
    goalContinues: true,
    batch: {
      cursor: { epoch: 'e', sequence: 1 },
      items: [],
      removedItemIds: ['gone'],
      submissions: []
    }
  }
  expect(goalContinuesAfterStructuredAgentSessionBatch(false, event)).toBe(true)
  expect(
    goalContinuesAfterStructuredAgentSessionBatch(true, {
      ...event,
      goalContinues: undefined,
      batch: { ...event.batch, removedItemIds: [] }
    })
  ).toBe(true)
  expect(
    restatesStructuredAgentSessionHostWork({ goalContinues: true }, { goalContinues: false })
  ).toBe(false)
})
