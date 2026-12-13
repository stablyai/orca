import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { trimRetainedItems } from './structured-agent-session-item-retention'

const row = (sequence: number, id: string): AgentJournalRenderItem =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture only reads itemId and sequence.
  ({ itemId: id, sequence, revision: 1, observedAt: 0, body: { kind: 'status' } }) as never

describe('trimRetainedItems', () => {
  it('never keeps part of a sequence: older pages read only before the oldest kept one', () => {
    const later = Array.from({ length: 4 }, (_, i) => row(i + 2, `r${i}`))
    const items = [row(1, 'a'), row(1, 'b'), ...later]
    const kept = trimRetainedItems(items, 5, 100)
    expect(kept.map((item) => item.itemId)).toEqual(['r0', 'r1', 'r2', 'r3'])
  })

  it('keeps a sequence that fills the whole window whole', () => {
    const items = Array.from({ length: 6 }, (_, i) => row(7, `s${i}`))
    expect(trimRetainedItems(items, 3, 100)).toHaveLength(6)
  })
})
