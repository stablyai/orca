// Perf contract: grouping reads a tool row's turn against its own group's reply only, so the work
// grows with the rows and not with the turns above them (#82408 fixed the fold's repeat work).

import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatToolFoldKind } from '../../tools/native-chat-tool-fold'
import { groupNativeChatFoldUnitMembers } from './native-chat-fold-units'

function history(size: number, onTurnRead: () => void): NativeChatMessage[] {
  return Array.from({ length: size }, (_, index) => ({
    id: `row-${index}`,
    role: 'assistant',
    blocks:
      index % 3 === 0
        ? [{ type: 'text', text: 'Reply' }]
        : [{ type: 'tool-call', name: 'Read', input: {}, callId: `call-${index}` }],
    timestamp: 1,
    source: 'transcript',
    // A reply's first tool row shares its turn; the second opens the next turn.
    get turnItemId() {
      onTurnRead()
      return `turn-${Math.floor((index + 1) / 3)}`
    }
  }))
}

it.each([
  [300, 800],
  [3_000, 8_000],
  [30_000, 80_000]
])('reads turns linearly when grouping %i rows', (size, turnReads) => {
  let reads = 0
  const rows = history(size, () => (reads += 1))
  const kinds = new Map(rows.map((row) => [row, nativeChatToolFoldKind(row)]))
  const members = groupNativeChatFoldUnitMembers(rows, kinds)
  expect(members.length).toBe((size / 3) * 2)
  expect(reads).toBe(turnReads)
})
