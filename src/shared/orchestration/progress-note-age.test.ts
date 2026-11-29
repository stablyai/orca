import { describe, expect, it } from 'vitest'
import { progressNoteText } from './progress-note-age'

describe('progressNoteText', () => {
  const now = Date.parse('2026-11-29T20:07:00Z')
  const at = Date.parse('2026-11-29T08:13:00Z')

  it('labels a note with its age unless the agent is mid-turn and wrote it in this turn, recently', () => {
    const clock = new Date(at).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
    const aged = `running checks (note from ${clock}, 11h ago)`
    expect(progressNoteText({ note: 'running checks', updatedAt: at, midTurn: false, now })).toBe(
      aged
    )
    // Mid-turn does not make a 12-hour-old note current.
    expect(
      progressNoteText({
        note: 'running checks',
        updatedAt: new Date(at).toISOString(),
        midTurn: true,
        now
      })
    ).toBe(aged)
    // Written before the running turn began.
    expect(
      progressNoteText({
        note: 'running checks',
        updatedAt: now - 60_000,
        midTurn: true,
        turnStartedAt: now - 30_000,
        now
      })
    ).toBe(
      `running checks (note from ${new Date(now - 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}, 1m ago)`
    )
    expect(
      progressNoteText({ note: 'running checks', updatedAt: now - 60_000, midTurn: true, now })
    ).toBe('running checks')
  })
})
