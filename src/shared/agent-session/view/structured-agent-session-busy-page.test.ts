import { expect, it } from 'vitest'
import { structuredAgentSessionHistoryPageBusy } from './structured-agent-session-busy-page'

const idle = {
  hasNewer: false,
  backgroundTasks: null,
  nextQueuedMessageId: null,
  latestTurn: {
    itemId: 'turn',
    observedAt: 1,
    turn: { turnId: 'turn', state: 'completed' as const }
  },
  working: false,
  goalContinues: false,
  actionablePromptIds: []
}

it('treats a live provider-continued goal as busy even after its command turn ends', () => {
  expect(structuredAgentSessionHistoryPageBusy(idle)).toBe(false)
  expect(structuredAgentSessionHistoryPageBusy({ ...idle, goalContinues: true })).toBe(true)
  expect(structuredAgentSessionHistoryPageBusy({ ...idle, goalContinues: undefined })).toBe(false)
})
