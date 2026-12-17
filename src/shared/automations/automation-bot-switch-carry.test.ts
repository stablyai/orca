import { describe, expect, it } from 'vitest'
import { botSwitchCarryRefusals } from './automation-bot-switch-carry'

describe('botSwitchCarryRefusals', () => {
  const ada = { name: 'Ada' }

  it('refuses a wait or a webhook and allows a switch that keeps neither', () => {
    expect(botSwitchCarryRefusals({ once: { by: 1 } }, ada, {}).wait).toBe(
      'A wait answers in the chat that made it, so it stays with its bot; make a new wait with --bot Ada.'
    )
    expect(
      botSwitchCarryRefusals(
        { on: [{ id: 'hook', source: 'webhook', event: 'call', rev: 0 }] },
        ada,
        {}
      ).webhook
    ).toBe(
      'Its webhook belongs to the bot it runs as now; make a new automation with --bot Ada for a webhook.'
    )
    expect(
      botSwitchCarryRefusals(
        { on: [{ id: 'r', source: 'github', event: 'comment', in: ['acme/repo'] }] },
        ada,
        {}
      ).places
    ).toBe(
      'Its events name places or people looked up for the bot it runs as now; give its events again with --on for Ada.'
    )
    expect(botSwitchCarryRefusals({}, ada, {})).toEqual({
      wait: null,
      places: null,
      google: null,
      webhook: null
    })
  })

  it('refuses a retained Gmail or Calendar account the new bot cannot use', () => {
    const ada = { name: 'Ada', google: true as const, googleAccounts: ['ada@x.com'] }
    const keptOut =
      "Ada can't use other@x.com. Its Google accounts: ada@x.com. Ask your owner to add it in Orca."
    expect(
      botSwitchCarryRefusals(
        { on: [{ id: 'm', source: 'gmail', event: 'new_email', account: 'other@x.com' }] },
        ada,
        {}
      ).google
    ).toBe(keptOut)
    expect(
      botSwitchCarryRefusals(
        {
          on: [
            {
              id: 'c',
              source: 'calendar',
              event: 'starting_soon',
              minutesBefore: 10,
              account: 'other@x.com'
            }
          ]
        },
        ada,
        {}
      ).google
    ).toBe(keptOut)
    expect(
      botSwitchCarryRefusals(
        {
          on: [
            { id: 'm', source: 'gmail', event: 'new_email', account: 'ADA@x.com' },
            {
              id: 'c',
              source: 'calendar',
              event: 'starting_soon',
              minutesBefore: 10,
              account: 'ada@x.com'
            }
          ]
        },
        { name: 'Ada', google: true, googleAccounts: ['Ada@x.com'] },
        {}
      ).google
    ).toBeNull()
    expect(
      botSwitchCarryRefusals(
        { on: [{ id: 'm', source: 'gmail', event: 'new_email', account: 'other@x.com' }] },
        { name: 'Ada', google: true },
        {}
      ).google
    ).toBeNull()
    expect(
      botSwitchCarryRefusals({ on: [{ id: 'm', source: 'gmail', event: 'new_email' }] }, ada, {})
        .google
    ).toBeNull()
    expect(
      botSwitchCarryRefusals(
        { on: [{ id: 'm', source: 'gmail', event: 'new_email', account: 'other@x.com' }] },
        ada,
        { on: [{ id: 'm', source: 'gmail', event: 'new_email', account: 'ada@x.com' }] }
      ).google
    ).toBeNull()
  })
})
