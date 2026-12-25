// Pins the local connectors' failure and paused lines to orca-cloud's connector-copy.ts wording.
import { expect, it } from 'vitest'
import { botPausedSentence, connectorFailureSentence } from './connector-failure-copy'

const AT = Date.UTC(2026, 11, 15, 12, 0)
const HOUR = 3_600_000
const TZ = 'America/New_York'

it('words each failure as the cloud does, without mentions', () => {
  const mac = { botName: 'Scout', platform: 'darwin' }
  const lines = [
    connectorFailureSentence({ category: 'signed_out', agentName: 'Codex' }, mac, AT),
    connectorFailureSentence({ category: 'signed_out' }, {}, AT),
    connectorFailureSentence(
      {
        category: 'usage_limit',
        agentName: 'Claude Code',
        usageLimit: { window: 'fiveHour', resetsAt: AT + 2 * HOUR },
        timeZone: TZ
      },
      mac,
      AT
    ),
    connectorFailureSentence(
      {
        category: 'usage_limit',
        agentName: 'Codex',
        usageLimit: { window: 'weekly', resetsAt: AT + 72 * HOUR },
        timeZone: 'Not/AZone'
      },
      mac,
      AT
    ),
    connectorFailureSentence({ category: 'usage_limit' }, mac, AT),
    connectorFailureSentence({ category: 'not_set_up', agentName: 'Codex' }, mac, AT),
    connectorFailureSentence({ category: 'not_set_up' }, { platform: 'win32' }, AT),
    connectorFailureSentence({ category: 'folder_missing' }, mac, AT),
    connectorFailureSentence({ category: 'folder_missing' }, { platform: 'linux' }, AT),
    connectorFailureSentence({ category: 'agent_error', agentName: 'Codex' }, mac, AT),
    connectorFailureSentence({ category: 'model_unavailable', agentName: 'Claude' }, mac, AT),
    connectorFailureSentence({ category: 'unconfirmed' }, mac, AT),
    botPausedSentence('Scout', true),
    botPausedSentence('Scout', false)
  ]
  expect(lines).toEqual([
    'Scout can’t use Codex until the bot’s owner signs in again.',
    'Orca can’t use its agent until the bot’s owner signs in again.',
    'The bot’s owner’s Claude Code account is out of usage until 9:00 AM EST. Send again then.',
    'The bot’s owner’s Codex account hit its weekly limit until Fri 12:00 PM UTC. Send again then.',
    'The bot’s owner’s agent account is out of usage for now. Try again later.',
    'Codex isn’t set up on the bot’s owner’s Mac, so Scout can’t run.',
    'The agent isn’t set up on the bot’s owner’s PC, so Orca can’t run.',
    'Scout’s folder is missing on the bot’s owner’s Mac, so it can’t run.',
    'The folder is missing on the bot’s owner’s computer.',
    'Codex ran into an error, so Scout stopped. Send again to retry.',
    'Claude can’t use this chat’s model, so Scout stopped. The bot’s owner can pick another model in Orca.',
    'Lost track of this on the bot’s owner’s Mac. It may still finish. Check Orca.',
    'Scout is paused. Turn it back on in Orca.',
    'Scout is paused. Ask the bot’s owner to turn it back on.'
  ])
})

it('names the model only for per-model weekly limits', () => {
  const mac = { botName: 'Scout', platform: 'darwin' }
  const resetsAt = AT + 72 * HOUR
  expect(
    connectorFailureSentence(
      {
        category: 'usage_limit',
        agentName: 'Claude Code',
        usageLimit: { window: 'weeklyModel', resetsAt, model: 'Fable' },
        timeZone: TZ
      },
      mac,
      AT
    )
  ).toBe(
    'The bot’s owner’s Claude Code account hit its Fable limit until Fri 7:00 AM EST. Send again then.'
  )
  expect(
    connectorFailureSentence(
      {
        category: 'usage_limit',
        agentName: 'Claude Code',
        usageLimit: { window: 'weekly', resetsAt, model: 'Fable' },
        timeZone: TZ
      },
      mac,
      AT
    )
  ).toBe(
    'The bot’s owner’s Claude Code account hit its weekly limit until Fri 7:00 AM EST. Send again then.'
  )
  expect(
    connectorFailureSentence(
      {
        category: 'usage_limit',
        agentName: 'Claude Code',
        usageLimit: { window: 'weeklyModel', resetsAt },
        timeZone: TZ
      },
      mac,
      AT
    )
  ).toBe(
    'The bot’s owner’s Claude Code account hit its weekly limit until Fri 7:00 AM EST. Send again then.'
  )
})
