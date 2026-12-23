import { expect, it } from 'vitest'
import { buildOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import { pluginHistorySessionId } from './plugin-history-session-id'

it('keeps Pi journal paths private without changing the native handle', () => {
  const journal = buildOrcaJournalSessionPath('/data/history.db', 'chat')
  const sessionId = '/private/project/2026-03-11_13c22c11-79da-483b-b2ab-bf1c4a2af503.jsonl'
  const row = { agent: 'pi', sessionId }
  expect(pluginHistorySessionId(row, journal)).toBe('13c22c11-79da-483b-b2ab-bf1c4a2af503')
  expect(
    pluginHistorySessionId(
      { agent: 'pi', sessionId: 'C:\\Users\\example\\sessions\\legacy.jsonl' },
      journal
    )
  ).toBe('legacy')
  const posix = { agent: 'pi', sessionId: '/data/pi/foo\\bar.jsonl' }
  expect(pluginHistorySessionId(posix, journal)).toBe('foo\\bar')
  expect(row.sessionId).toBe(sessionId)
})
