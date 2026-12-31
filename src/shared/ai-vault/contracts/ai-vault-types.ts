import type { AiVaultScanIssueText } from '../scanning/ai-vault-scan-issue-copy'
import type { AiVaultSessionMovedTo } from './ai-vault-session-moved-to'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { AgentSessionAccountHome } from '../../agent-session/lifecycle/accounts/agent-session-account-home'
import type { ExecutionHostId, ExecutionHostScope } from '../../execution-host/execution-host'
import { isValidCustomAcpAgentId } from '../../acp/custom-acp-agent-id'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

export const AI_VAULT_AGENTS = [
  'claude',
  'codebuddy',
  'qoder',
  'codex',
  'hermes',
  'pi',
  'omp',
  'prime-agent',
  'cursor',
  'gemini',
  'antigravity',
  'rovo',
  'copilot',
  'opencode',
  'opencode2',
  'zcode',
  'grok',
  'openclaw',
  'devin',
  'droid',
  'cline',
  'kimi',
  'muse',
  'jcode',
  'kiro',
  'dsh'
] as const satisfies readonly TuiAgent[]

// RPC clamps scopePaths to this bound because paths only widen discovery; matching producer-side caps are optional.
export const AI_VAULT_SCOPE_PATHS_MAX_COUNT = 64

// One host's list scan can take minutes on a busy server, far past the default remote RPC timeout.
export const AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS = 150_000

// IPC drops Error.name; recognize cancelled scans by this shared message literal.
export const AI_VAULT_SCAN_CANCELLED_MESSAGE = 'Agent Session History scan was cancelled'

export function isAiVaultScanCancelledError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.message.includes(AI_VAULT_SCAN_CANCELLED_MESSAGE))
  )
}

export type BuiltInAiVaultAgent = (typeof AI_VAULT_AGENTS)[number]
export type AiVaultAgent = BuiltInAiVaultAgent | (string & {})

export function isBuiltInAiVaultAgent(value: unknown): value is BuiltInAiVaultAgent {
  return AI_VAULT_AGENTS.some((agent) => agent === value)
}

export function isAiVaultAgent(value: unknown): value is AiVaultAgent {
  return (
    typeof value === 'string' && (isBuiltInAiVaultAgent(value) || isValidCustomAcpAgentId(value))
  )
}

/** The agents Session History may list `agent`'s sessions under. */
export function aiVaultHistoryAgents(agent: AiVaultAgent): AiVaultAgent[] {
  // One OpenCode store holds both versions' sessions, and the scanner labels current ones `opencode2`.
  return agent === 'opencode' || agent === 'opencode2' ? ['opencode', 'opencode2'] : [agent]
}

export type AiVaultScope = 'workspace' | 'project' | 'all'
export const AI_VAULT_SORTS = ['updated', 'created', 'name'] as const
export type AiVaultSort = (typeof AI_VAULT_SORTS)[number]
export type AiVaultSortDirection = 'asc' | 'desc'
/** Each sort starts in its natural direction: newest first for times, A to Z for names. */
export function defaultAiVaultSortDirection(sort: AiVaultSort): AiVaultSortDirection {
  return sort === 'name' ? 'asc' : 'desc'
}
export const AI_VAULT_SEARCH_SORTS = ['relevance', 'newest'] as const
/** Order of full-text search results; the list above has its own `AiVaultSort`. */
export type AiVaultSearchSort = (typeof AI_VAULT_SEARCH_SORTS)[number]
export type AiVaultSessionKind = 'all' | 'main' | 'subagents'
export type AiVaultGroup = 'project' | 'folder' | 'agent'

export const AI_VAULT_AGENT_LABELS = {
  claude: 'Claude',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder',
  codex: 'Codex',
  hermes: 'Hermes',
  pi: 'Pi',
  omp: 'OMP',
  'prime-agent': 'Prime Agent',
  cursor: 'Cursor',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  rovo: 'Rovo Dev',
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
  opencode2: 'OpenCode 2',
  zcode: 'ZCode',
  grok: 'Grok',
  openclaw: 'OpenClaw',
  devin: 'Devin',
  droid: 'Droid',
  cline: 'Cline',
  kimi: 'Kimi',
  muse: 'Muse',
  jcode: 'Jcode',
  kiro: 'Kiro',
  dsh: 'DeepSeek Harness'
} as const satisfies Record<BuiltInAiVaultAgent, string>

export type AiVaultSessionPreviewMessage = {
  role: 'user' | 'assistant' | 'system' | 'tool' | 'unknown'
  text: string
  timestamp: string | null
}

// Parent task-notification records report terminal status; recent transcript activity implies running.
export type AiVaultSubagentRunStatus = 'running' | 'completed' | 'failed' | 'stopped'

// Only on on-demand Task child rows; null for top-level scans.
export type AiVaultSessionSubagentInfo = {
  parentSessionId: string
  agentType: string | null
  status: AiVaultSubagentRunStatus | null
}

/** Where a title came from: the session's own name (a rename or provider-generated), or a stand-in such as its first prompt. */
export type AiVaultSessionTitleKind = 'named' | 'fallback'

export type AiVaultSession = {
  /** Recorded account home; null proves System default, absent means unknown. */
  accountHome?: AgentSessionAccountHome | null
  accountWslDistro?: string | null
  id: string
  executionHostId: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
  agent: AiVaultAgent
  sessionId: string
  title: string
  /** Claude and Codex only: whether `title` is the session's own name or a stand-in; absent means unclassified. */
  titleKind?: AiVaultSessionTitleKind
  cwd: string | null
  /** Host-proven spellings of `cwd` for matching scopes and resume targets; launch paths remain separate. */
  cwdAliases?: string[]
  /** Claude only: the folder it last ran in, when that isn't `cwd`. */
  latestCwd?: string
  /** Where the workspace that held `cwd` moved, as the host answered at a start or for a search hit; null when the chat can't simply go on there. Never in a listing. */
  movedTo?: AiVaultSessionMovedTo | null
  branch: string | null
  model: string | null
  filePath: string
  codexHome: string | null
  createdAt: string | null
  updatedAt: string | null
  modifiedAt: string
  messageCount: number
  totalTokens: number
  previewMessages: AiVaultSessionPreviewMessage[]
  /** The preview is empty because nothing read it, not because the conversation has no messages. */
  previewMessagesUnread?: boolean
  /** The opening ask fell outside the newest-N window; first-prompt readers must not search the surviving preview. */
  previewMessagesTruncated?: boolean
  /** Bounded opening-prompt identity for Antigravity history joins; never a rolling preview. */
  antigravityOpeningPrompt?: { hash: string; timestamp: string | null }
  /** One top-level artifact file in the agy conversation folder; revealing it opens that folder. */
  antigravityArtifactPath?: string
  /** Full first non-injected prompt only on on-demand getFirstUserPrompt reparses; list scans omit it for payload/cost. */
  firstUserPrompt?: string | null
  /** Latest provider-authenticated user prompt; absent when the transcript has no trustworthy signal. */
  lastUserPrompt?: string | null
  // Queued unflushed prompts preserve recovery evidence even when conversation turns were lost.
  queuedMessageCount: number
  // Task transcript count doubles as zero-turn recovery evidence; zero for agents without child transcripts.
  subagentTranscriptCount: number
  resumeCommand: string
  /** Set by resume preparation, never by a scan: replaces the agent's default command, not a user override. */
  installedAgentCommand?: string
  /** Independently listed workers, distinct from on-demand child transcripts. */
  subagentSource?: 'orca' | 'codex'
  /** Hosts before v1.4.133 omit it. */
  subagent?: AiVaultSessionSubagentInfo | null
  /** Present only when the negotiated client can open the native structured owner. */
  structuredSession?: {
    sessionId: string
    workspaceId: string
    /** The chat's agent now; present only when this row's file is from a conversation the chat has left. */
    agent?: string
  }
  /** The client's pairing with the listing server when it listed this row; host mutations are fenced to it. */
  hostPairingRevision?: number
}

export type AiVaultSubagentListArgs = {
  agent: AiVaultAgent
  parentFilePath: string
  // The session's host. Subagent transcripts are read from the local
  // filesystem, so non-local hosts resolve to an empty list.
  executionHostId?: ExecutionHostId
}

export type AiVaultSubagentListResult = {
  sessions: AiVaultSession[]
  issues: AiVaultScanIssue[]
}

/** On-demand full first-prompt read for Agent Session History copy/reuse. */
export type AiVaultFirstUserPromptArgs = {
  agent: AiVaultAgent
  filePath: string
  // Required for OpenCode SQLite rows (filePath is the db; session is a row id).
  sessionId?: string
  // Transcripts are local-FS only; non-local hosts resolve to null prompt.
  executionHostId?: ExecutionHostId
  codexHome?: string | null
}

export type AiVaultFirstUserPromptResult = {
  prompt: string | null
}

// Offer normal resume only with real conversation evidence. Count previews too when parser metadata lacks turns; zero-turn files otherwise reopen empty.
export function isAiVaultSessionResumableContent(
  session: Pick<AiVaultSession, 'messageCount' | 'previewMessages'>
): boolean {
  return (
    session.messageCount > 0 ||
    session.previewMessages.some(
      (message) => message.role === 'user' || message.role === 'assistant'
    )
  )
}

export function aiVaultSessionRecoverableSignalCount(
  session: Pick<AiVaultSession, 'queuedMessageCount' | 'subagentTranscriptCount'>
): number {
  return Math.max(0, session.queuedMessageCount) + Math.max(0, session.subagentTranscriptCount)
}

// Show zero-turn queued/subagent recovery content distinctly instead of hiding it as empty.
export function isAiVaultSessionRecoverableEmpty(
  session: Pick<
    AiVaultSession,
    'messageCount' | 'previewMessages' | 'queuedMessageCount' | 'subagentTranscriptCount'
  >
): boolean {
  return (
    !isAiVaultSessionResumableContent(session) && aiVaultSessionRecoverableSignalCount(session) > 0
  )
}

export type AiVaultScanIssue = {
  executionHostId?: ExecutionHostId
  agent: AiVaultAgent
  // 'notice' rows are scanner commentary (issue-list overflow), never a failure.
  kind?: 'host' | 'scope' | 'notice'
  path: string
  message: string
} & Omit<AiVaultScanIssueText, 'message'>

export type AiVaultListArgs = {
  /** Opts a selected runtime-host refresh into content-conditional replies. */
  afterFingerprint?: string | null
  /** Opt-in promises this client starts IDE history in a new CLI conversation. */
  includeAntigravityIdeSessions?: boolean
  /** Also return sessions archived in Claude, so a lookup by id can still find one. Older hosts ignore it. */
  includeArchived?: boolean
  limit?: number
  unlimited?: boolean
  force?: boolean
  // Scope paths preserve older relevant sessions outside the globally recency-capped result.
  scopePaths?: readonly string[]
  /** Return only scopePaths sessions, without the global recency pass. Older hosts ignore it; clients still filter. */
  scopeOnly?: boolean
  executionHostScope?: ExecutionHostScope
  requestToken?: string
  /** An automatic refresh (focus, a new session), not the user: it is no use of an idle host and
   *  never wakes one. A host never receives it; it only tags this client's call to the host. */
  background?: boolean
  /** A person asked for this one host's list (Refresh, a host pick): it may start the host if Orca
   *  stopped it idle, as the person's other calls do. Never set with `background`. */
  wake?: boolean
}

/** Cap scope paths for a host; a capped scope can't answer alone, so it drops scopeOnly. */
export function boundedAiVaultScopeArgs(
  scopePaths: readonly string[] | undefined,
  scopeOnly: boolean | undefined
): Pick<AiVaultListArgs, 'scopePaths' | 'scopeOnly'> {
  if (!scopePaths) {
    return {}
  }
  return scopeOnly === true &&
    scopePaths.length > 0 &&
    scopePaths.length <= AI_VAULT_SCOPE_PATHS_MAX_COUNT
    ? { scopePaths, scopeOnly: true }
    : { scopePaths: scopePaths.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT) }
}

export type AiVaultListResult = {
  /** Local scan entry that produced this result; absent for remote and merged results. */
  scanId?: string
  fingerprint?: string
  /** Requires the caller to reuse the exact previously received body. */
  unchanged?: true
  sessions: AiVaultSession[]
  /** Scanned rows the host's listing hid (deleted chats, a chat's other conversations): depth checks still count them. */
  hiddenRowCount?: number
  issues: AiVaultScanIssue[]
  scannedAt: string
  /** A WSL SQLite reader was still preparing during this scan; do not cache partial results. */
  wslReaderPreparing?: true
  /** Set only by the desktop IPC boundary: this scan was superseded, so its empty body means "nothing to apply". */
  cancelled?: true
}

export function aiVaultAgentLabel(agent: AiVaultAgent): string {
  return isBuiltInAiVaultAgent(agent) ? AI_VAULT_AGENT_LABELS[agent] : formatAgentTypeLabel(agent)
}
