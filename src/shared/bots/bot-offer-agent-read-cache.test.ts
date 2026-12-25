import { describe, expect, it } from 'vitest'
import { forgetSettledBotOfferRead, sharedBotOfferRead } from './bot-offer-agent-read-cache'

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
    const card = (holdsAnswer = false) =>
      sharedBotOfferRead(
        store,
        'host',
        read,
        (ok) => ok,
        () => now,
        holdsAnswer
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
    await card(true) // A card with an answer to fall back on waits the minute out.
    expect(reads).toBe(2)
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

  it.each([10, 100])(
    'drops only the settled stale answer across %i retries while preserving pending reads and newer answers',
    async (retries) => {
      const store = new Map()
      let reads = 0
      const answers: ((value: { tag: string }) => void)[] = []
      const read = () => {
        reads += 1
        return new Promise<{ tag: string }>((resolve) => answers.push(resolve))
      }
      const ask = () => sharedBotOfferRead(store, 'host', read, () => true)

      const first = ask()
      const stale = { tag: 'check-failed' }
      answers[0](stale)
      expect(await first).toBe(stale)
      expect(reads).toBe(1)

      // First retry drops the specific settled stale answer and starts one replacement read.
      forgetSettledBotOfferRead(store, 'host', stale)
      const replacement = ask()
      expect(reads).toBe(2)

      // Repeated retries while pending must not drop the replacement read.
      const joined: Promise<{ tag: string }>[] = [replacement]
      for (let i = 1; i < retries; i += 1) {
        forgetSettledBotOfferRead(store, 'host', stale)
        joined.push(ask())
      }
      expect(reads).toBe(2)

      const fresh = { tag: 'ready' }
      answers[1](fresh)
      expect(await Promise.all(joined)).toEqual(Array.from({ length: retries }, () => fresh))

      // A stale caller retrying after the newer answer settled must not discard the newer answer.
      forgetSettledBotOfferRead(store, 'host', stale)
      expect(await ask()).toBe(fresh)
      expect(reads).toBe(2)
    }
  )
})
