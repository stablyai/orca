export type TabPopoutKind = 'chat' | 'terminal'

export type TabPopoutTarget = {
  tabId: string
  worktreeId: string
  title: string
  kind: TabPopoutKind
  agent?: string
  executionHostId?: string
  sessionId?: string
  ptyId?: string
}

const MAX_ID_LEN = 256
const MAX_TITLE_LEN = 512

export function admitTabPopoutTarget(value: unknown): TabPopoutTarget | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const raw = value as Record<string, unknown>
  if (
    typeof raw.tabId !== 'string' ||
    raw.tabId.length === 0 ||
    raw.tabId.length > MAX_ID_LEN ||
    typeof raw.worktreeId !== 'string' ||
    raw.worktreeId.length === 0 ||
    raw.worktreeId.length > MAX_ID_LEN ||
    typeof raw.title !== 'string' ||
    (raw.kind !== 'chat' && raw.kind !== 'terminal')
  ) {
    return null
  }
  const sessionId =
    typeof raw.sessionId === 'string' &&
    raw.sessionId.length > 0 &&
    raw.sessionId.length <= MAX_ID_LEN
      ? raw.sessionId
      : undefined
  const ptyId =
    typeof raw.ptyId === 'string' && raw.ptyId.length > 0 && raw.ptyId.length <= MAX_ID_LEN
      ? raw.ptyId
      : undefined
  const agent =
    typeof raw.agent === 'string' && raw.agent.length > 0 && raw.agent.length <= 64
      ? raw.agent
      : undefined
  const executionHostId =
    typeof raw.executionHostId === 'string' &&
    raw.executionHostId.length > 0 &&
    raw.executionHostId.length <= MAX_ID_LEN
      ? raw.executionHostId
      : undefined
  return {
    tabId: raw.tabId,
    worktreeId: raw.worktreeId,
    title: raw.title.slice(0, MAX_TITLE_LEN) || (raw.kind === 'chat' ? 'Agent Chat' : 'Terminal'),
    kind: raw.kind,
    ...(agent ? { agent } : {}),
    ...(executionHostId ? { executionHostId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(ptyId ? { ptyId } : {})
  }
}
