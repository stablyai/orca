import { describe, expect, it, vi } from 'vitest'
import {
  getNativeChatMessageDay,
  getNativeChatMessageTimeFormatter
} from './native-chat-message-time'

describe('formatCompact', () => {
  const formatter = getNativeChatMessageTimeFormatter('en-US')
  const now = new Date(2026, 10, 21, 15, 0)

  it('names the day before when given a word for it', () => {
    const at = (day: number) =>
      formatter.formatCompact(new Date(2026, 10, day, 23, 59), now, 'Yesterday')
    expect(at(20)).toBe('Yesterday')
    expect(at(19)).toBe('Nov 19')
  })

  it("shows only the time for today's messages", () => {
    const time = formatter.formatCompact(new Date(2026, 10, 21, 3, 53), now)
    expect(time.replace(/\s/g, ' ')).toBe('3:53 AM')
  })

  it('shows only the day for older messages, with the year once it differs', () => {
    expect(formatter.formatCompact(new Date(2026, 10, 20, 12, 0), now)).toBe('Nov 20')
    expect(formatter.formatCompact(new Date(2025, 10, 20, 12, 0), now)).toBe('Nov 20, 2025')
  })
})

describe('invalid timeZone resilience', () => {
  it('falls back to runtime default instead of throwing when timeZone is Etc/Unknown or invalid', () => {
    const date = new Date(Date.UTC(2026, 10, 21, 12, 0))
    const expectedTime = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit'
    }).format(date)

    for (const timeZone of ['Etc/Unknown', '', 'Not/A_Zone']) {
      const formatter = getNativeChatMessageTimeFormatter('en-US', { date, timeZone })
      expect(formatter.format(date, date)).toBe(expectedTime)
      expect(formatter.formatCompact(date, date)).toBe(expectedTime)
      expect(formatter.formatFull(date).length).toBeGreaterThan(0)
    }
  })

  it('handles resolvedOptions().timeZone returning Etc/Unknown via getNativeChatMessageDay', () => {
    const originalResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...originalResolvedOptions.call(this), timeZone: 'Etc/Unknown' }
      })

    try {
      const now = Date.UTC(2026, 10, 21, 15, 0)
      const day = getNativeChatMessageDay(now)
      const formatter = getNativeChatMessageTimeFormatter('en-US', day)
      expect(formatter.formatFull(day.date).length).toBeGreaterThan(0)
    } finally {
      spy.mockRestore()
    }
  })

  it('still honors valid explicit timeZones like UTC and America/Los_Angeles', () => {
    const date = new Date(Date.UTC(2026, 10, 21, 12, 0))
    const utc = getNativeChatMessageTimeFormatter('en-US', { date, timeZone: 'UTC' })
    const la = getNativeChatMessageTimeFormatter('en-US', { date, timeZone: 'America/Los_Angeles' })

    expect(utc.formatFull(date).replace(/\s/g, ' ')).toContain('12:00:00 PM')
    expect(la.formatFull(date).replace(/\s/g, ' ')).toContain('4:00:00 AM')
  })
})
