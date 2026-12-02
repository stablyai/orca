// Example payloads for the schedule wire (WS-13). See cloud-bots-wire-fixtures.ts.
import { BOT, CONV, EVENT, ROUTE, RUN, T0, USER_A, req } from './cloud-bots-wire-fixture-samples'

const SCHEDULE = 'cbj_0123456789abcdef01234567'
const policy = {
  missed: 'latest_within_grace',
  graceMs: 3_600_000,
  overlap: 'skip',
  minIntervalMinutes: 15
}
const accepted = {
  fireKey: String(T0),
  kind: 'scheduled',
  slotAt: T0,
  outcome: 'accepted',
  detail: null,
  eventId: EVENT,
  conversationId: CONV,
  runId: RUN,
  requestedByUserId: null,
  at: T0 + 12_000
}
const skipped = {
  fireKey: 'manual:0123456789abcdef01234567',
  kind: 'manual',
  slotAt: null,
  outcome: 'skipped_overlap',
  detail: { openRunId: RUN, phase: 'needs_you' },
  eventId: null,
  conversationId: null,
  runId: RUN,
  requestedByUserId: USER_A,
  at: T0 + 60_000
}
const schedule = {
  scheduleId: SCHEDULE,
  botId: BOT,
  routeId: ROUTE,
  name: 'Weekday triage',
  prompt: 'Triage the new flaky-test issues and open a PR for the worst one.',
  cron: '0 9 * * 1-5',
  timezone: 'America/New_York',
  conversationMode: 'new',
  state: 'active',
  nextRunAt: T0 + 86_400_000,
  policy,
  lastFire: accepted,
  etag: String(T0),
  createdByUserId: USER_A,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
  stateChangedByUserId: USER_A,
  stateChangedAt: T0 - 86_400_000
}
const paused = {
  ...schedule,
  conversationMode: 'single',
  state: 'paused',
  nextRunAt: null,
  lastFire: null,
  etag: String(T0 + 1)
}

export const CLOUD_BOTS_SCHEDULE_WIRE_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  // cloud-bots-schedule-wire.ts
  ListSchedulesResponse: [{ schedules: [schedule, paused] }, { schedules: [] }],
  CreateScheduleRequest: [
    req({
      name: 'Weekday triage',
      prompt: 'Triage the new flaky-test issues.',
      cron: '0 9 * * 1-5',
      timezone: 'America/New_York',
      conversationMode: 'new'
    }),
    req({
      name: 'Nightly',
      prompt: 'Update the dependency report.',
      cron: '30 2 * * *',
      timezone: 'Europe/Berlin',
      conversationMode: 'single',
      state: 'paused'
    })
  ],
  ScheduleResponse: [{ schedule }, { schedule: paused }],
  PatchScheduleRequest: [
    req({ expectedEtag: String(T0), state: 'paused' }),
    req({ expectedEtag: String(T0), cron: '0 10 * * 1-5', timezone: 'Asia/Tokyo', name: 'Later' })
  ],
  RunScheduleResponse: [
    {
      fire: { ...accepted, kind: 'manual', slotAt: null, requestedByUserId: USER_A },
      conversationId: CONV,
      runId: RUN
    },
    { fire: skipped, conversationId: null, runId: null }
  ],
  ListScheduleFiresQuery: [{}, { before: `${T0}.${T0}`, limit: 20 }],
  ListScheduleFiresResponse: [
    { fires: [skipped, accepted], nextBefore: null },
    {
      fires: [
        {
          ...accepted,
          fireKey: String(T0 - 3_600_000),
          slotAt: T0 - 3_600_000,
          outcome: 'missed',
          detail: { dueAt: T0 - 3_600_000, seenAt: T0 },
          eventId: null,
          conversationId: null,
          runId: null
        },
        {
          ...accepted,
          outcome: 'refused',
          detail: { refusal: 'bot_not_enabled' },
          conversationId: null,
          runId: null
        },
        {
          ...accepted,
          outcome: 'skipped_capacity',
          detail: { reason: 'bot_waiting_for_capacity' },
          eventId: null,
          conversationId: null,
          runId: null
        }
      ],
      nextBefore: `${T0}.${T0}`
    }
  ],
  PreviewScheduleRequest: [
    { v: 1, cron: '0 9 * * 1-5', timezone: 'America/New_York' },
    { v: 1, cron: '*/5 * * * *', timezone: 'UTC', count: 3 }
  ],
  PreviewScheduleResponse: [
    { ok: true, nextRuns: [T0, T0 + 86_400_000], policy },
    { ok: false, reason: 'too_frequent', nextRuns: [], policy }
  ]
}
