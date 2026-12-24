import { expect, it } from 'vitest'
import { pluginHistorySessionId } from './plugin-history-session-id'

it('keeps Pi paths and literal headers distinct even when a header matches a projected key', () => {
  const first = { agent: 'pi', sessionId: '/a/foo\\bar.jsonl' }
  const second = { agent: 'pi', sessionId: '/b/foo\\bar.jsonl' }
  expect(pluginHistorySessionId(first)).toBe(
    '8b07d4bce02f7570c62d191e6110aaaeb8944be394a7e00afee0e762a79659f1-pi'
  )
  expect(pluginHistorySessionId(second)).toBe(
    'a9dbdd124ae0b94316b3b98083622b3791b523b05e35e125ea2efdd01df590e9-pi'
  )
  const header = pluginHistorySessionId({ agent: 'pi', sessionId: 'pi/a' })
  expect(header).toBe('1bb5a19d64a0f0d48a2290d738a0f2e17763b22f6d45ac0c5607744491a4effd-pi')
  expect(pluginHistorySessionId({ agent: 'pi', sessionId: header })).toBe(
    'c5c68ce17d84fba1880db86f68cc8312afc7d102288d78b26b9f995c42adb566-pi'
  )
})
