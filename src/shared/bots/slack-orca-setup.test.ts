// Bodies and refusals are the connector's own (its slack-manager routes and setup tests).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ConnectorBotSlackStateResponse,
  ConnectorBotSlackViaOrcaResponse,
  slackCloudFailure
} from '../connector-bot-slack-contract'
import {
  inAnySlackWorkspace,
  settleSlackSetup,
  slackOrcaLimit,
  slackOrcaShown,
  slackOrcaStart,
  slackOrcaWorkspace,
  slackSetupTeamIds
} from './slack-orca-setup'

const link = { authorizeUrl: 'https://slack.com/oauth/v2/authorize', expiresAt: 1_900_000_000_000 }
const today = { appId: 'A3', ...link }
const created = { state: 'created', teamId: 'T1', appId: 'A2' }
const at = (step: string, own: object = { state: 'not_created' }) =>
  ConnectorBotSlackStateResponse.parse({
    ...own,
    teams: 'teamId' in own ? [own] : [],
    viaOrca: [{ teamId: 'T1', teamName: 'Acme', step }]
  })
const waiting = { kind: 'orca', teamId: 'T1', already: false, link: null } as const

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('is today’s way wherever the cloud names no such workspace', () => {
  for (const own of [{ state: 'not_created' }, created, { state: 'uncertain', teamId: 'T1' }]) {
    const state = ConnectorBotSlackStateResponse.parse({ ...own, teams: [] })
    expect(slackOrcaStart(state, 'T1')).toBeNull()
    expect(slackSetupTeamIds(state, ['T2'])).toEqual(['T2'])
  }
})

it('goes on where a setup was left, also after its link ended or the app restarted', () => {
  expect(slackOrcaStart(at('waiting'), 'T1')).toMatchObject({ ...waiting, teamName: 'Acme' })
  expect(slackOrcaStart(at('adding', created), 'T1')).toEqual({ kind: 'adding', teamId: 'T1' })
  // Someone else's approval is never taken for a setup of this bot's.
  expect(slackOrcaWorkspace(at('waiting'))).toMatchObject({ teamId: 'T1' })
  expect(slackOrcaWorkspace(at('allow'))).toBeNull()
  expect(slackOrcaStart(at('allow'), 'T1')).toMatchObject({ kind: 'orca', already: true })
  expect(slackOrcaStart(at('ready'), 'T1')).toEqual({ kind: 'adding', teamId: 'T1' })
  // A bot with its own app keeps it, whatever was started before.
  expect(slackOrcaStart(at('waiting', created), 'T1')).toBeNull()
})

it('leaves the wait once Slack answered: Orca adds the bot, or asks how it stands', () => {
  expect(slackOrcaShown(waiting, at('waiting'))).toBe(waiting)
  expect(slackOrcaShown(waiting, at('ready'))).toEqual({ kind: 'adding', teamId: 'T1' })
  expect(slackOrcaShown(waiting, at('ready', created))).toEqual({ kind: 'adding', teamId: 'T1' })
})

it('keeps the wait for Orca, and a link nobody used, though the bot has an app', () => {
  const fresh = { ...waiting, link }
  expect(slackOrcaShown(fresh, at('waiting', created))).toBe(fresh)
  expect(slackOrcaShown(fresh, at('ready', created))).toBe(fresh)
  expect(slackOrcaShown(waiting, at('waiting', created))).toBe(waiting)
  expect(slackOrcaShown(waiting, at('allow', created))).toBe(waiting)
})

type Answer = [status: number, body: { [field: string]: unknown; error?: string; message?: string }]

it('says so when Slack’s answer to adding the bot got lost, but not while Orca still adds it', () => {
  const lost = { kind: 'uncertain', teamId: 'T1' }
  // grant_expired: the same for a colleague, who has no token to renew.
  for (const own of [
    { state: 'uncertain', teamId: 'T1' },
    { state: 'grant_expired', teamId: 'T1' }
  ]) {
    expect(slackOrcaShown(waiting, at('ready', own))).toEqual(lost)
    expect(slackOrcaStart(at('ready', own), 'T1')).toEqual(lost)
    expect(slackOrcaShown(waiting, at('adding', own))).toBe(waiting)
    expect(slackOrcaShown(waiting, at('waiting', own))).toBe(waiting)
  }
})

async function settle(answers: Answer[], unasked?: true) {
  const onAdding = vi.fn()
  const settled = settleSlackSetup(
    'T1',
    async () => {
      const [status, body] = answers.shift()!
      return status === 200
        ? { ok: true, value: ConnectorBotSlackViaOrcaResponse.parse(body) }
        : slackCloudFailure({ status, error: body.error ?? '', message: body.message })
    },
    { current: () => true, onAdding, unasked }
  )
  await vi.runAllTimersAsync()
  return { settled: await settled, left: answers.length, adding: onAdding.mock.calls.length }
}

it('ends every answer in a step, today’s link, or a refusal the screens know', async () => {
  expect((await settle([[200, today]])).settled).toEqual({ app: today })
  expect((await settle([[200, today]], true)).settled).toMatchObject({
    step: { kind: 'prepare', ownApproval: true }
  })
  expect((await settle([[200, { state: 'allow', ...link }]])).settled).toMatchObject({
    step: { kind: 'orca', already: false, link }
  })
  const refusals: Answer[] = [
    [400, { error: 'grant_expired' }],
    [503, { error: 'slack_unavailable' }],
    [502, { error: 'slack_refused', message: 'too_many_new_bots' }],
    [502, { error: 'slack_refused', message: 'too_many_bots' }]
  ]
  for (const refusal of refusals) {
    const { settled } = await settle([refusal])
    expect(settled).toMatchObject({ ok: false, error: refusal[1].error })
    expect(slackOrcaLimit(refusal[1].message)).toBe(refusal[0] === 502)
  }
})

it('names the admin step only when the cloud does, else goes today’s way', async () => {
  for (const approval of ['needed', 'requested', 'denied']) {
    const step = { kind: 'admin', teamId: 'T1', approval }
    const answer: Answer = [200, { ...today, adminApproval: approval }]
    expect((await settle([answer])).settled).toEqual({ step })
    expect((await settle([answer], true)).settled).toEqual({ step })
  }
  const later: Answer = [200, { ...today, adminApproval: 'a later word' }]
  expect((await settle([later])).settled).toEqual({ app: today })
  expect((await settle([later], true)).settled).toMatchObject({
    step: { kind: 'prepare', ownApproval: true }
  })
})

it('asks again while Orca adds this bot or another one, until it is in', async () => {
  const busy: Answer = [200, { state: 'busy' }]
  const adding: Answer = [200, { state: 'adding' }]
  expect(await settle([busy, adding, [200, { state: 'installed' }]])).toEqual({
    settled: { step: { kind: 'installed', teamId: 'T1' } },
    left: 0,
    adding: 2
  })
})

it('gives up on an endless wait with a refusal the screens know', async () => {
  const send = vi.fn(async () => ({ ok: true as const, value: { state: 'busy' as const } }))
  const settled = settleSlackSetup('T1', send, { current: () => true, onAdding: () => {} })
  await vi.advanceTimersByTimeAsync(6 * 60_000)
  expect(await settled).toEqual({ ok: false, error: 'slack_unavailable' })
})

it('counts the bot as in Slack by where it is installed, and by its record only while that is unread', () => {
  const second = {
    state: 'installed',
    teamId: 'T2',
    appId: 'A3',
    botUserId: 'UB',
    installerUserId: 'U1'
  }
  const read = (state: object) =>
    ({ status: 'ready', slack: ConnectorBotSlackStateResponse.parse(state) }) as const
  // The record lists the app from when it is made.
  expect(inAnySlackWorkspace(read({ ...created, teams: [created] }), true)).toBe(false)
  expect(inAnySlackWorkspace(read({ ...created, teams: [created, second] }), false)).toBe(true)
  // An older cloud sends no teams.
  expect(inAnySlackWorkspace(read(second), false)).toBe(true)
  for (const status of ['loading', 'failed'] as const) {
    expect(inAnySlackWorkspace({ status }, true)).toBe(true)
    expect(inAnySlackWorkspace({ status }, false)).toBe(false)
  }
})
