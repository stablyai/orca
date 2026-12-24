import { expect, it } from 'vitest'
import { botGroupRoomOrder } from './bot-group-room-order'
import type { BotGroupMessage } from './bot-group-schema'

// PR #80216: placing a woken line walks back over the owner's lines alone, never every earlier line.
it('reads the lines of N woken turns in a number of steps that grows with N, not its square', () => {
  let reads = 0
  const count = 1_000
  const lines = Array.from({ length: count }, (_, index) => ({
    id: index === 0 ? 'post1' : `woken:${index}`,
    sequence: index + 1,
    createdAt: index,
    ...(index === 0 ? {} : { rootRequestId: 'post1', rootSequence: 1 }),
    get author(): BotGroupMessage['author'] {
      reads += 1
      return index === 0 ? { kind: 'owner' } : { kind: 'bot', id: 'bot-0', name: 'Scout' }
    }
  }))
  botGroupRoomOrder(lines)
  expect(reads).toBeLessThan(count * 5)
})
