import type { AiVaultSession } from '../contracts/ai-vault-types'

export function aiVaultSessionAt(cwd: string): AiVaultSession {
  return {
    id: cwd,
    executionHostId: 'local',
    agent: 'claude',
    sessionId: cwd,
    title: '',
    cwd,
    branch: null,
    model: null,
    filePath: `/sessions${cwd}`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-01T00:00:00.000Z',
    messageCount: 1,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}
