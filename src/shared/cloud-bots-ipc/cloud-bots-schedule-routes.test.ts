import { describe, expect, it } from 'vitest'
import { InvalidParams } from './cloud-bots-route-paths'
import { ROUTES } from './cloud-bots-routes'
import { SCHEDULE_ROUTES } from './cloud-bots-schedule-routes'

const BOT = 'cb_0123456789abcdef01234567'
const SCHEDULE = 'cbj_0123456789abcdef01234567'
const BODY = { v: 1, requestId: 'req_schedule_1' } as const

describe('Cloud bot schedule routes', () => {
  it('builds each path under the bot, and the preview under the team', () => {
    expect(SCHEDULE_ROUTES.listSchedules.path({ botId: BOT })).toBe(
      `/v1/cloud-bots/${BOT}/schedules`
    )
    expect(
      SCHEDULE_ROUTES.patchSchedule.path({
        botId: BOT,
        scheduleId: SCHEDULE,
        body: { ...BODY, expectedEtag: '1', state: 'paused' }
      })
    ).toBe(`/v1/cloud-bots/${BOT}/schedules/${SCHEDULE}`)
    expect(SCHEDULE_ROUTES.runSchedule.path({ botId: BOT, scheduleId: SCHEDULE, body: BODY })).toBe(
      `/v1/cloud-bots/${BOT}/schedules/${SCHEDULE}/run`
    )
    expect(
      SCHEDULE_ROUTES.listScheduleFires.path({ botId: BOT, scheduleId: SCHEDULE, limit: 10 })
    ).toBe(`/v1/cloud-bots/${BOT}/schedules/${SCHEDULE}/fires?limit=10`)
    expect(
      SCHEDULE_ROUTES.previewSchedule.path({
        body: { v: 1, cron: '0 9 * * 1', timezone: 'UTC' }
      })
    ).toBe('/v1/cloud-bots/schedules/preview')
  })

  it('refuses a malformed schedule id or page size before any request', () => {
    expect(() =>
      SCHEDULE_ROUTES.stopSchedule.path({ botId: BOT, scheduleId: '../runs', body: BODY })
    ).toThrow(InvalidParams)
    expect(() =>
      SCHEDULE_ROUTES.listScheduleFires.path({ botId: BOT, scheduleId: SCHEDULE, limit: 500 })
    ).toThrow(InvalidParams)
  })

  it('is part of the op table main dispatches from', () => {
    expect(ROUTES.previewSchedule).toBe(SCHEDULE_ROUTES.previewSchedule)
    expect(ROUTES.listScheduleFires.method).toBe('GET')
  })
})
