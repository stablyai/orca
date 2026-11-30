import { describe, expect, it } from 'vitest'
import { sharedBotOfferRead } from './bot-offer-agent-read-cache'

describe('one agent read per computer for its offer cards', () => {
  it('shares a read until it answers, for a minute after, and reads again after a failure', async () => {
    const store = new Map()
    let now = 0
    let reads = 0
    const answers: ((ok: boolean) => void)[] = []
    const read = () => {
      reads += 1
      return new Promise<boolean>((resolve) => answers.push(resolve))
    }
    const card = () =>
      sharedBotOfferRead(
        store,
        'host',
        read,
        (ok) => ok,
        () => now
      )

    const first = card()
    now = 120_000 // A slow computer: cards mounting meanwhile still share the pending read.
    const second = card()
    expect(reads).toBe(1)
    answers[0](true)
    await Promise.all([first, second])
    now += 59_000
    await card()
    expect(reads).toBe(1)

    now += 2_000
    const stale = card()
    expect(reads).toBe(2)
    answers[1](false)
    await stale
    void card()
    expect(reads).toBe(3)
    answers[2](true)
    await card()

    // A computer no card asks about keeps no answer past its minute once another is read.
    now += 61_000
    void sharedBotOfferRead(
      store,
      'other',
      read,
      (ok) => ok,
      () => now
    )
    expect([...store.keys()]).toEqual(['other'])
  })
})
