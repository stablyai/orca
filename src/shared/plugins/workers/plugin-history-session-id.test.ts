import { expect, it } from 'vitest'
import { buildOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import { pluginHistorySessionId } from './plugin-history-session-id'

it('distinguishes Pi journals with the same filename without exposing either path', () => {
  const journal = buildOrcaJournalSessionPath('/data/history.db', 'chat')
  const first = { agent: 'pi', sessionId: '/a/foo\\bar.jsonl' }
  const second = { agent: 'pi', sessionId: '/b/foo\\bar.jsonl' }
  expect(pluginHistorySessionId(first, journal)).toBe(
    '8b07d4bce02f7570c62d191e6110aaaeb8944be394a7e00afee0e762a79659f1'
  )
  expect(pluginHistorySessionId(second, journal)).toBe(
    'a9dbdd124ae0b94316b3b98083622b3791b523b05e35e125ea2efdd01df590e9'
  )
  expect(pluginHistorySessionId(first, '/a/pi.jsonl')).toBe('/a/foo\\bar.jsonl')
})
