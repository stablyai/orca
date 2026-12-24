import { expect, it } from 'vitest'
import { buildOrcaJournalSessionPath } from '../../ai-vault/session-display/orca-journal-session-path'
import { pluginHistoryChatId } from './plugin-history-chat-id'

it('keeps an inferred owner off a second transcript with the same provider ID', () => {
  const row = {
    executionHostId: 'local',
    sessionId: 'shared-thread',
    structuredSession: { sessionId: 'native-chat' },
    filePath: buildOrcaJournalSessionPath('/data/history.sqlite', 'native-chat')
  }
  expect(pluginHistoryChatId(row)).toBe('native-chat')
  expect(
    pluginHistoryChatId({
      ...row,
      filePath: String.raw`\\wsl.localhost\Ubuntu\home\ada\shared-thread.jsonl`
    })
  ).toBeUndefined()
  expect(
    pluginHistoryChatId({
      ...row,
      filePath: buildOrcaJournalSessionPath('/data/history.sqlite', 'other-chat')
    })
  ).toBeUndefined()
  expect(pluginHistoryChatId({ ...row, executionHostId: 'ssh:other' })).toBeUndefined()
})
