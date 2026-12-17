import { describe, expect, it } from 'vitest'
import {
  BotLookAroundSchema,
  LOOK_AROUND_EVERY,
  LOOK_AROUND_EVERY_LABELS,
  lookAroundCustomAfter,
  lookAroundCustomForEdit,
  lookAroundCustomForUpdate,
  lookAroundIntervalMs,
  lookAroundSlotMinutes,
  patchLookAround
} from './bot-look-around'
import { lookAroundCustomProblem } from './bot-look-around-custom'
import { lookAroundEveryLabel } from './bot-look-around-every-label'

const saved = { on: true, weekdaysOnly: true, focus: '' }
const hours = { on: true, intervalMinutes: 30, from: '09:00', to: '12:00' }

describe('a Look around setting saved before custom hours', () => {
  it('reads unchanged, with no zone, so its hours stay on the host’s clock', () => {
    const old = { ...saved, every: 'twice-daily', since: 5 }
    const read = BotLookAroundSchema.parse(old)
    expect(read).toEqual(old)
    expect(lookAroundSlotMinutes(read)).toEqual([480, 780])
    expect(lookAroundIntervalMs(read)).toBe(5 * 60 * 60 * 1000)
  })

  it('reads a choice or zone it does not know as the default, not as a voided bot', () => {
    const read = BotLookAroundSchema.parse({
      ...saved,
      every: 'hourly-ish',
      timeZone: 'Mars/Olympus',
      custom: { on: true, intervalMinutes: 5, from: '09:00', to: '08:00' }
    })
    expect(read.every).toBe('every-4h')
    expect(read.timeZone).toBeUndefined()
    expect(read.custom).toBeUndefined()
  })
})

describe('a custom schedule', () => {
  it('looks from its start, every interval, up to and including its end', () => {
    expect(
      lookAroundSlotMinutes({
        every: 'every-4h',
        custom: { on: true, intervalMinutes: 90, from: '09:00', to: '12:00' }
      })
    ).toEqual([540, 630, 720])
  })

  it('waits a day for the first look when it looks once a day, as Each morning does', () => {
    const once = { on: true, intervalMinutes: 60, from: '09:00', to: '09:30' }
    expect(lookAroundIntervalMs({ every: 'mornings', custom: once })).toBe(24 * 60 * 60 * 1000)
    expect(lookAroundIntervalMs({ every: 'every-2h', custom: hours })).toBe(30 * 60 * 1000)
  })

  it.each([
    [{ intervalMinutes: 60, from: '18:00', to: '09:00' }, 'past midnight'],
    [{ intervalMinutes: 60, from: '09:00', to: '09:00' }, 'past midnight'],
    [{ intervalMinutes: 15, from: '09:00', to: '18:00' }, '30 to 720'],
    [{ intervalMinutes: 60, from: '9am', to: '18:00' }, '24-hour']
  ])('refuses %j', (custom, reason) => {
    expect(lookAroundCustomProblem(custom)).toContain(reason)
  })

  it('lays an edit over what is saved, and refuses custom parts for a preset', () => {
    const before = { custom: { ...hours, intervalMinutes: 60, to: '18:00' } }
    expect(lookAroundCustomAfter(before, undefined, { intervalMinutes: 30 })).toEqual({
      custom: { on: true, intervalMinutes: 30, from: '09:00', to: '18:00' }
    })
    expect(lookAroundCustomAfter(before, undefined, { to: '08:00' })).toHaveProperty('problem')
    expect(lookAroundCustomAfter({}, undefined, { from: '10:00' })).toHaveProperty('problem')
    expect(lookAroundCustomAfter(before, 'every-2h', undefined)).toEqual({})
    expect(lookAroundCustomAfter({}, 'custom', undefined)).toEqual({
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }
    })
  })
})

describe('a custom schedule read by a client that only knows presets', () => {
  const custom = BotLookAroundSchema.parse(
    patchLookAround(
      BotLookAroundSchema.parse({ ...saved, every: 'every-4h' }),
      { custom: hours },
      1
    )
  )

  it('keeps `every` a preset that has hours and a label, so nothing indexes past its table', () => {
    expect(custom.every).toBe('every-2h')
    expect(LOOK_AROUND_EVERY[custom.every][0]).toBe(8)
    expect(LOOK_AROUND_EVERY_LABELS[custom.every]).toBe('Every 2 hours, 8 AM to 8 PM')
    expect(lookAroundEveryLabel({ every: custom.every }, (_key, fallback) => fallback)).toBe(
      'Every 2 hours, 8 AM to 8 PM'
    )
  })

  it('follows the hours: fewer looks a day, a nearer preset', () => {
    const once = { on: true, intervalMinutes: 720, from: '09:00', to: '09:30' }
    expect(patchLookAround(custom, { custom: once }, 2).every).toBe('mornings')
    expect(
      patchLookAround(custom, { custom: { intervalMinutes: 180, to: '18:00' } }, 2).every
    ).toBe('every-4h')
  })

  it('turns the hours off when a preset is picked, and keeps them for later', () => {
    const back = patchLookAround(custom, { every: 'twice-daily' }, 3)
    expect(back).toMatchObject({ every: 'twice-daily', custom: { ...hours, on: false } })
    expect(lookAroundSlotMinutes(back)).toEqual([480, 780])
    expect(patchLookAround(back, { custom: { on: true } }, 4)).toMatchObject({
      every: 'every-2h',
      custom: hours
    })
  })

  it('keeps the zone it was set in through a preset change', () => {
    const zoned = patchLookAround(custom, { timeZone: 'Asia/Shanghai' }, 2)
    expect(patchLookAround(zoned, { every: 'mornings' }, 3).timeZone).toBe('Asia/Shanghai')
  })
})

describe('an edit that may not touch the schedule', () => {
  it('leaves the saved hours alone for a focus-only edit, and fills defaults for --every custom', () => {
    expect(lookAroundCustomForEdit({ custom: hours }, {})).toEqual({})
    expect(lookAroundCustomForEdit({}, {})).toEqual({})
    expect(lookAroundCustomForEdit({}, { every: 'custom' })).toEqual({
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }
    })
  })
})

describe('a Settings edit of the custom hours', () => {
  it('lays the named part over the hours saved now and checks the result', () => {
    const before = { custom: { on: true, intervalMinutes: 60, from: '09:00', to: '17:00' } }
    expect(lookAroundCustomForUpdate(before, { from: '10:00' })).toEqual({
      custom: { on: true, intervalMinutes: 60, from: '10:00', to: '17:00' }
    })
    expect(lookAroundCustomForUpdate(before, { from: '17:30' })).toHaveProperty('problem')
    expect(lookAroundCustomForUpdate(before, { intervalMinutes: 5 })).toHaveProperty('problem')
  })

  it('refuses a part named while the hours are off, but lets Custom be turned on', () => {
    const off = { custom: { ...hours, on: false } }
    expect(lookAroundCustomForUpdate(off, { to: '11:00' })).toHaveProperty('problem')
    expect(lookAroundCustomForUpdate({}, { from: '10:00' })).toHaveProperty('problem')
    expect(lookAroundCustomForUpdate(off, { on: true })).toEqual({ custom: hours })
    expect(lookAroundCustomForUpdate({}, { on: true })).toEqual({
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }
    })
  })
})
