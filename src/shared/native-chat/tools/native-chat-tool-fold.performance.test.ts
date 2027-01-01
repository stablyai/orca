// Perf contract: merging ended own-call commands into one unbroken run stays linear in block reads
// (#100752 rescanned owner.blocks on every ended command: 95,701 reads at 300 and 9,057,001 at 3,000).

import { expect, it } from 'vitest'
import { backgroundTaskJournalBody } from '../input/task-lists/native-chat-background-task-row'
import type { NativeChatBlock, NativeChatMessage } from '../native-chat-types'
import { foldToolMessages } from './native-chat-tool-fold'

it.each<[number, number]>([
  [300, 6_000],
  [3_000, 60_000]
])('folds %i ended own-call commands in one run within %i block.type reads', (count, maxReads) => {
  let reads = 0
  const track = (block: NativeChatBlock): NativeChatBlock => {
    const type = block.type
    const tracked = { ...block }
    Object.defineProperty(tracked, 'type', {
      enumerable: true,
      get: () => {
        reads += 1
        return type
      }
    })
    return tracked
  }

  const rows: NativeChatMessage[] = []
  for (let index = 0; index < count; index += 1) {
    const id = `w${index}`
    rows.push({
      id: `c${index}`,
      role: 'assistant',
      timestamp: 5,
      source: 'transcript',
      blocks: [
        track({ type: 'tool-call', name: 'Bash', input: {}, callId: id, state: 'completed' })
      ]
    })
    rows.push({
      id: `t${index}`,
      role: 'system',
      timestamp: 5,
      source: 'transcript',
      blocks: backgroundTaskJournalBody({
        type: 'background-task',
        taskId: id,
        parentToolUseId: id,
        kind: 'command',
        label: 'x',
        state: 'done',
        summary: 'o'
      }).blocks.map(track)
    })
  }

  const folded = foldToolMessages(rows)
  expect(folded).toHaveLength(1)
  expect(folded[0]!.blocks).toHaveLength(count * 2)
  expect(reads).toBeLessThanOrEqual(maxReads)
})
