import { describe, expect, it } from 'vitest'
import { deviceTimeZone } from './bot-look-around'
import { lookAroundEveryInZone, lookAroundIntlClock } from './bot-look-around-every-label'

const t = (_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace(/{{(\w+)}}/g, (_match, name: string) => String(values?.[name] ?? ''))
const custom = { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }

describe('the custom schedule as a phone says it', () => {
  it('names the saved zone only when it is not the device’s, on the saved clock', () => {
    const elsewhere = deviceTimeZone() === 'Asia/Shanghai' ? 'America/New_York' : 'Asia/Shanghai'
    expect(
      lookAroundEveryInZone(
        { every: 'every-2h' as const, custom, timeZone: elsewhere },
        t,
        (time) => time
      )
    ).toBe(`Every hour, 09:00 to 18:00 (${elsewhere})`)
    expect(
      lookAroundEveryInZone(
        { every: 'every-2h' as const, custom, timeZone: deviceTimeZone() },
        t,
        (time) => time
      )
    ).toBe('Every hour, 09:00 to 18:00')
    expect(lookAroundEveryInZone({ every: 'every-2h' as const, custom }, t, (time) => time)).toBe(
      'Every hour, 09:00 to 18:00'
    )
  })

  it('writes times in the locale it is given, not the device’s', () => {
    expect(lookAroundIntlClock('en-US')('09:00')).toBe('9:00 AM')
    expect(lookAroundIntlClock('ja-JP')('09:00')).toBe('9:00')
  })
})
