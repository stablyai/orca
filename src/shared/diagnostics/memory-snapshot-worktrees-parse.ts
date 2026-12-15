import type { ChatAgentMemory, SessionMemory, WorktreeMemory } from './process-stats-types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function parseMemorySnapshotUnattributedCount(value: unknown): number {
  const count = isRecord(value) ? finiteNumber(value.unattributedTerminalCount) : null
  return count !== null && count > 0 ? Math.floor(count) : 0
}

// A diagnostics.memory reply's rows; independently updated servers may send mixed shapes, so keep
// valid rows and reject malformed data.
export function parseMemorySnapshotWorktrees(value: unknown): WorktreeMemory[] | null {
  if (!isRecord(value) || !Array.isArray(value.worktrees)) {
    return null
  }
  const worktrees: WorktreeMemory[] = []
  for (const row of value.worktrees) {
    const cpu = isRecord(row) ? finiteNumber(row.cpu) : null
    const memory = isRecord(row) ? finiteNumber(row.memory) : null
    if (
      !isRecord(row) ||
      typeof row.worktreeId !== 'string' ||
      typeof row.repoId !== 'string' ||
      cpu === null ||
      memory === null
    ) {
      continue
    }
    worktrees.push({
      worktreeId: row.worktreeId,
      worktreeName: typeof row.worktreeName === 'string' ? row.worktreeName : row.worktreeId,
      repoId: row.repoId,
      repoName: typeof row.repoName === 'string' ? row.repoName : row.repoId,
      cpu,
      memory,
      sessions: Array.isArray(row.sessions) ? row.sessions.flatMap(parseSessionMemory) : [],
      ...(Array.isArray(row.chats) && row.chats.length > 0
        ? { chats: row.chats.flatMap(parseChat) }
        : {}),
      history: Array.isArray(row.history)
        ? row.history.flatMap((sample) => finiteNumber(sample) ?? [])
        : []
    })
  }
  return worktrees
}

function parseSessionMemory(value: unknown): SessionMemory[] {
  if (!isRecord(value) || typeof value.sessionId !== 'string') {
    return []
  }
  const cpu = finiteNumber(value.cpu)
  const memory = finiteNumber(value.memory)
  if (cpu === null || memory === null) {
    return []
  }
  return [
    {
      sessionId: value.sessionId,
      paneKey: typeof value.paneKey === 'string' ? value.paneKey : null,
      pid: finiteNumber(value.pid) ?? 0,
      cpu,
      memory
    }
  ]
}

function parseChat(value: unknown): ChatAgentMemory[] {
  const cpu = isRecord(value) ? finiteNumber(value.cpu) : null
  const memory = isRecord(value) ? finiteNumber(value.memory) : null
  if (
    !isRecord(value) ||
    cpu === null ||
    memory === null ||
    typeof value.agentSessionId !== 'string' ||
    typeof value.agent !== 'string'
  ) {
    return []
  }
  return [
    {
      cpu,
      memory,
      agentSessionId: value.agentSessionId,
      agent: value.agent,
      name: typeof value.name === 'string' ? value.name : null
    }
  ]
}
