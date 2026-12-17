import { describe, expect, it } from 'vitest'
import { botEventTriggerRefusal } from './bot-event-sources'

describe('botEventTriggerRefusal', () => {
  it('refuses a Gmail or Calendar account outside the bot’s list and allows one it can use', () => {
    const ada = { name: 'Ada', google: true as const, googleAccounts: ['ada@x.com'] }
    expect(
      botEventTriggerRefusal(ada, [
        { source: 'gmail', event: 'new_email', account: 'ada@x.com' },
        { source: 'calendar', event: 'starting_soon', account: 'other@x.com' }
      ])
    ).toBe(
      "Ada can't use other@x.com. Its Google accounts: ada@x.com. Ask your owner to add it in Orca."
    )
    expect(
      botEventTriggerRefusal({ name: 'Ada', google: true, googleAccounts: [] }, [
        { source: 'gmail', event: 'new_email', account: 'other@x.com' },
        { source: 'calendar', event: 'starting_soon', account: 'extra@x.com' }
      ])
    ).toBe(
      "Ada can't use other@x.com, extra@x.com: no Google accounts are chosen for Ada. Ask your owner to choose one in Orca."
    )
    expect(
      botEventTriggerRefusal(ada, [{ source: 'gmail', event: 'new_email', account: 'ADA@x.com' }])
    ).toBeNull()
    expect(
      botEventTriggerRefusal({ name: 'Ada', google: true }, [
        { source: 'calendar', event: 'starting_soon', account: 'other@x.com' }
      ])
    ).toBeNull()
    expect(botEventTriggerRefusal(ada, [{ source: 'gmail', event: 'new_email' }])).toBeNull()
  })
})
