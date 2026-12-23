import { expect, it } from 'vitest'
import { pluginHistorySelectionSchema } from './plugin-session-history'

it('limits the selected row to local references without paths or transcript metadata', () => {
  const row = {
    hostId: 'local',
    agent: 'zcode',
    sessionId: 'session-42',
    workspaceId: 'identity:wt2:local:abc'
  }
  expect(pluginHistorySelectionSchema.parse(row)).toEqual(row)
  for (const extra of [
    { hostId: 'ssh:other' },
    { agent: 'unknown-provider' },
    { workspaceId: 'repo::/home/me/project' },
    { workspaceId: 'identity:wt2:ssh:other:abc' },
    { sessionId: 'C:\\Users\\me\\chat' },
    { sessionId: '%2Fhome%2Fme' },
    { filePath: '/home/me/session.jsonl' },
    { chatId: '/home/me/chat' },
    { title: 'Private chat' }
  ]) {
    expect(pluginHistorySelectionSchema.safeParse({ ...row, ...extra }).success).toBe(false)
  }
})
