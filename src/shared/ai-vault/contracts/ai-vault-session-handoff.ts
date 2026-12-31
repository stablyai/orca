import type { ExecutionHostId } from '../../execution-host/execution-host'
import { splitOpenCodeSqliteCandidate } from '../../agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { resolveNativeChatTranscriptAgent } from '../../native-chat/native-chat-agent-support'
import type { AiVaultAgent } from './ai-vault-types'

/** Agents whose rows name one conversation inside an account-wide database. */
export function isAiVaultDatabaseAgent(
  agent: AiVaultAgent
): agent is Extract<AiVaultAgent, 'opencode' | 'opencode2' | 'zcode' | 'hermes'> {
  return resolveNativeChatTranscriptAgent(agent) === 'opencode' || agent === 'hermes'
}

/** True for database-backed agents and SQLite-backed Devin rows (unlike exported Devin JSON files). */
export function isAiVaultDatabaseSession(session: {
  agent: AiVaultAgent
  filePath?: string
}): boolean {
  return (
    isAiVaultDatabaseAgent(session.agent) ||
    (session.agent === 'devin' &&
      typeof session.filePath === 'string' &&
      splitOpenCodeSqliteCandidate(session.filePath, 'devin') !== null)
  )
}

/** Rows whose host must save, find or unpack the conversation before a new agent can read it. */
export function isHostPreparedAiVaultHandoff(session: {
  agent: AiVaultAgent
  filePath: string
}): boolean {
  return (
    isAiVaultDatabaseSession(session) ||
    // Kimi's state file names which of its logs is the conversation.
    (session.agent === 'kimi' && getRuntimePathBasename(session.filePath) === 'state.json') ||
    // Codex and DeepSeek Harness compress their logs.
    /\.zstd?$/i.test(session.filePath)
  )
}

/** How long a hand-off waits for the host's saved copy before using the preview. */
export const AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS = 30_000

export type AiVaultSessionHandoffArgs = {
  agent: AiVaultAgent
  /** The row's path; for a database, its file or `<db>#<session id>`. */
  filePath: string
  sessionId?: string
  executionHostId?: ExecutionHostId
}

/** Absent `transcriptPath`: no saved copy (older host, SSH row, unreadable database); use the preview. */
export type AiVaultSessionHandoffResult = { transcriptPath?: string }

/** Reads a host's answer; anything but a non-empty path keeps the preview hand-off. */
export function readAiVaultSessionHandoffResult(value: unknown): AiVaultSessionHandoffResult {
  const transcriptPath =
    value && typeof value === 'object' && 'transcriptPath' in value ? value.transcriptPath : null
  return typeof transcriptPath === 'string' && transcriptPath ? { transcriptPath } : {}
}

/** The host's hand-off prompts for one History row; `full` only when the new agent can read a saved transcript. */
export type AiVaultSessionHandoffPrompts = { focused?: string; full?: string }
