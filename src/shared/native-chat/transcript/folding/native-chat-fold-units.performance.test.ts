// Perf contract: placing tool rows by turn reads each row's turn once per grouping walk, and folding
// a formed group reads none again (#82408 fixed the fold's repeat work while a run streams).

import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatToolFoldKind } from '../../tools/native-chat-tool-fold'
import { buildNativeChatFoldUnits } from './native-chat-fold-units'

let turnReads = 0

function row(index: number, blocks: NativeChatMessage['blocks']): NativeChatMessage {
  const message: NativeChatMessage = {
    id: `row-${index}`,
    role: 'assistant',
    blocks,
    timestamp: 1,
    source: 'transcript'
  }
  // Not enumerable, so copying a row is not counted as reading its turn.
  return Object.defineProperty(message, 'turnItemId', {
    get: () => {
      turnReads += 1
      return 'turn'
    }
  })
}

const call = (index: number) =>
  row(index, [{ type: 'tool-call', name: 'Read', input: {}, callId: `call-${index}` }])

it.each([300, 3_000, 30_000])('reads each turn once when a run of %i rows gains a tool', (size) => {
  const run = [
    row(0, [{ type: 'text', text: 'Reply' }]),
    ...Array.from({ length: size - 1 }, (_, index) => call(index + 1))
  ]
  const kinds = { get: nativeChatToolFoldKind }
  const units = buildNativeChatFoldUnits(run, kinds, new Map(), (rows) => rows)
  turnReads = 0
  const previous = new Map(units.map((unit) => [unit.sources[0]!.id, unit]))
  const next = buildNativeChatFoldUnits([...run, call(size)], kinds, previous, (rows) => rows)
  expect(next.map((unit) => unit.rows[0]!.blocks.length)).toEqual([size + 1])
  expect(turnReads).toBe(size + 1)
})
