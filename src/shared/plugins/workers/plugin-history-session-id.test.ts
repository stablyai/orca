import { expect, it } from 'vitest'
import { pluginHistorySessionId } from './plugin-history-session-id'

it('derives stable, distinct plugin IDs from Pi keys with separators', () => {
  const first = { agent: 'pi', sessionId: '/a/foo\\bar.jsonl' }
  const second = { agent: 'pi', sessionId: '/b/foo\\bar.jsonl' }
  expect(pluginHistorySessionId(first)).toBe(
    '8b07d4bce02f7570c62d191e6110aaaeb8944be394a7e00afee0e762a79659f1'
  )
  expect(pluginHistorySessionId(second)).toBe(
    'a9dbdd124ae0b94316b3b98083622b3791b523b05e35e125ea2efdd01df590e9'
  )
  expect(pluginHistorySessionId({ agent: 'pi', sessionId: 'pi/a' })).toBe(
    '1bb5a19d64a0f0d48a2290d738a0f2e17763b22f6d45ac0c5607744491a4effd'
  )
})
