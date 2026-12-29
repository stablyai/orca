// Which screen a setup waiting for Orca's approval gets. "You only do this once" must never be told to
// someone who approves Orca again, and a Cancel in Slack reaches Orca only as `adding`.
import { expect, it } from 'vitest'
import type { ConnectorBotSlackStateResponse } from '../connector-bot-slack-contract'
import {
  settleSlackSetup,
  slackOrcaOpened,
  slackOrcaShown,
  slackOrcaStart
} from './slack-orca-setup'

type Place = NonNullable<ConnectorBotSlackStateResponse['viaOrca']>[number]
const link = { authorizeUrl: 'https://slack.example/authorize', expiresAt: 1_900_000_000_000 }
const slack = (...viaOrca: Place[]): ConnectorBotSlackStateResponse => ({
  state: 'not_created',
  teams: [],
  viaOrca
})

async function asked(botId: string, before: ConnectorBotSlackStateResponse | null, unasked?: true) {
  const result = await settleSlackSetup(
    'T1',
    async () => ({ ok: true, value: { state: 'allow', ...link } }),
    { botId, before, unasked, current: () => true, onAdding: () => {} }
  )
  if (!result || !('step' in result) || result.step.kind !== 'orca') {
    throw new Error('expected the step for Orca’s approval')
  }
  return result.step
}

it('says "only once" only where Orca is in none of their workspaces', async () => {
  expect((await asked('new', { state: 'not_created' })).screen).toBe('first')
  for (const before of [
    null,
    slack({ teamId: 'T1', step: 'allow' }),
    slack({ teamId: 'T1', step: 'ready' }),
    slack({ teamId: 'T1', step: 'waiting' }),
    slack({ teamId: 'T2', step: 'ready' })
  ]) {
    expect((await asked('new', before)).screen).toBe('unopened')
  }
})

it('tells a cancelled approval from a key that ended', async () => {
  const cancelled = slack({ teamId: 'T1', step: 'adding' })
  expect((await asked('back', cancelled, true)).screen).toBe('declined')
  expect((await asked('back', slack({ teamId: 'T1', step: 'ready' }), true)).screen).toBe(
    'unopened'
  )
})

it('waits for Slack only once its page was opened', async () => {
  const waiting = slack({ teamId: 'T1', step: 'waiting' })
  const first = await asked('left', { state: 'not_created' })
  expect(slackOrcaOpened('left', first, false)).toEqual(first)
  expect(slackOrcaStart(waiting, 'T1', 'left')).toMatchObject({ screen: 'first', link: null })
  const again = await asked('left', waiting)
  expect(again.screen).toBe('first')
  const elsewhere = slack({ teamId: 'T1', step: 'waiting' }, { teamId: 'T2', step: 'ready' })
  expect(slackOrcaStart(elsewhere, 'T1', 'left')).toMatchObject({ screen: 'unopened' })
  expect(slackOrcaShown(first, elsewhere)).toEqual({ ...first, screen: 'unopened' })
  expect(slackOrcaOpened('left', again, true)).toMatchObject({ screen: 'waiting', link: null })
  expect(slackOrcaStart(waiting, 'T1', 'left')).toMatchObject({ screen: 'waiting' })
})

it('lets no late answer of an older attempt undo a newer one', async () => {
  const waiting = slack({ teamId: 'T1', step: 'waiting' })
  // Nothing says that Slack's page was opened, as after a restart.
  expect(slackOrcaStart(waiting, 'T1', 'late')).toMatchObject({ screen: 'unopened' })
  let answer = (): void => {}
  const older = settleSlackSetup(
    'T1',
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ ok: true, value: { state: 'allow', ...link } })
      }),
    { botId: 'late', before: { state: 'not_created' }, current: () => true, onAdding: () => {} }
  )
  slackOrcaOpened('late', await asked('late', waiting), true)
  answer()
  await older
  expect(slackOrcaStart(waiting, 'T1', 'late')).toMatchObject({ screen: 'waiting' })
})
