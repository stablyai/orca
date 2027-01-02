import type { ThreadState } from '../../threads/thread-wire'
import type { StructuredAgentSessionBotRequest } from '../../agent-session/requests/structured-agent-session-bot-request'
import type { DictationTerm } from '../../speech/dictation/dictation-dictionary'
import type { SmartTier } from '../../sidebar-list/sorting/sort-stamps'
import type {
  AgentStatusState,
  AgentType,
  AgentWorkingMode
} from '../../agent-status/contracts/agent-status-types'
import type { AgentMainAgentStatus } from '../../agent-status/lifecycle/main-agent-status'
import type { ProgramStatusFacet } from '../../program-status/facet'
import type { AgentListVerdict } from '../../agent-status/presentation/agent-list-status'
import type {
  CheckStatus,
  ProviderCheckSummary
} from '../../github/pull-requests/pull-request-types'
import type { AgentChildWorkView } from '../../agent-status/child-work/agent-status-child-work-view'
import type { AgentSubagentSnapshot } from '../../agent-status/contracts/agent-status-subagent-snapshot'
import type { RuntimeTerminalInteractiveWait } from '../../terminal/runtime/runtime-terminal-contracts'
import type { BaseRefSearchResult, Repo } from '../../repository/repo-types'
import type { RemoveWorktreeResult } from '../create-types'
import type {
  CrossStoreWorkspaceLineage,
  WorkspaceLineageEdge,
  WorkspaceLineage,
  WorktreeLineage
} from '../lineage-types'
import type { RuntimeListingHostScope } from '../../execution-host/runtime-listing-host-scope'
import type { GitWorktreeInfo, Worktree } from '../types'
import type { WorktreeStatus } from '../row-display/worktree-status-rollup'

export type RuntimeWorktreeAgentRow = {
  paneKey: string
  /** What `worker-start --terminal` takes for this agent: its terminal handle, or a chat's session address. Old hosts omit it. */
  address?: string
  /** The host's Orca id for this agent's conversation (a chat's /clear root); old hosts omit it. */
  orcaSessionId?: string
  parentPaneKey: string | null
  /** Nesting from a past assignment: this row's news is still yours, and the parent's title stands. */
  restoredParent?: true
  state: AgentStatusState
  workingMode?: AgentWorkingMode
  agentType: AgentType | null
  prompt: string
  taskTitle: string | null
  displayName: string | null
  /** The name desktop's compact row leads with (rename, chat or live title). Old hosts omit it. */
  conversationName?: string
  /** `conversationName` names a forked native chat, drawn after the fork mark. Old hosts omit it. */
  conversationForked?: true
  lastAssistantMessage: string | null
  toolName: string | null
  toolInput: string | null
  interrupted: boolean
  /** Main-agent state/verdict/clock even while subagents keep the row working; old hosts omit it, falling back to interrupted. */
  mainAgent?: AgentMainAgentStatus
  /** Same as `terminal show`, only when requested: null is "looked, no wait"; absent is not evaluated (structured workers, old hosts). */
  agentWait?: RuntimeTerminalInteractiveWait | null
  stateStartedAt: number
  updatedAt: number
  /** Native canonical views win over the CLI roster, including an explicit empty list. */
  children?: AgentChildWorkView[]
  subagents?: AgentSubagentSnapshot[]
  /** The host's freshness verdict, since its clock can differ from the client's. */
  subagentObservation?: 'live' | 'unverifiable'
  restoredUnconfirmed?: boolean
  /** A structured host still owns the provider child, so age alone cannot stale it. Old hosts omit this. */
  structuredHostOwned?: true
  /** A connected PTY backs the row, so a stale row reads "No update in …" rather than idle. Old hosts omit this. */
  hasLivePty?: true
  /** The program's own OSC 7501 report; never decides `state`. Optional: old hosts never send it. */
  programStatus?: ProgramStatusFacet
  /** How the Agents list shows this agent (from the desktop window, or the owner's host marks when headless). Omitted by old hosts and for a turn newer than a window's last verdicts. */
  activity?: AgentListVerdict
  /** A bot chat's newest request from a person or automation; null when only Orca has written to it. Old hosts omit it. */
  botLatestRequest?: StructuredAgentSessionBotRequest | null
  /** Omitted for workers and bots' chats, and by old hosts. */
  thread?: ThreadState
  /** Orders it as desktop's thread list does: the person's last message, else its turn's or state's start. Old hosts omit it. */
  placedAt?: number
}

export type RuntimeWorktreePsSummary = {
  workspaceKind?: 'git' | 'folder-workspace'
  worktreeId: string
  repoId: string
  hostId?: Worktree['hostId']
  /** Host-qualified identity; tells same-id rows on different hosts apart. Absent from older hosts. */
  identity?: Worktree['identity']
  terminalPlatform?: NodeJS.Platform
  repo: string
  path: string
  priorWorktreeIds?: string[]
  branch: string
  isArchived: boolean
  isMainWorktree: boolean
  hasHostSidebarActivity: boolean
  worktreeInstanceId?: string
  lineageWorktreeInstanceId?: string
  parentWorktreeInstanceId?: string
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  /** This row's parent in another Orca store; lineage fields above stay null for it, so older readers show it standalone. */
  crossStoreParent?: CrossStoreWorkspaceLineage
  /** Its folder workspace parent; null for none, absent from older hosts. Lineage fields above stay null for it. */
  workspaceLineage?: WorkspaceLineageEdge | null
  displayName: string
  workspaceStatus: string
  sortOrder: number
  manualOrder?: number
  lastActivityAt?: number
  /** The owning host's Smart stamps (sidebar-list/sort-stamps.ts); absent tier is Rest. */
  smartTier?: SmartTier
  smartAt?: number
  /** Set by a host that writes sort stamps: clients sort Recent and Smart by them alone. */
  sortedByStamps?: true
  createdAt?: number
  creatorProvenance?: Worktree['creatorProvenance']
  botOwner?: Worktree['botOwner']
  linkedIssue: number | null
  /** The cached PR the desktop's PR lanes read, else a linked number with state UNCACHED_LINKED_PR_STATE. Old hosts omit title/url/checks. */
  linkedPR: {
    number: number
    state: string
    title?: string
    url?: string
    checksStatus?: CheckStatus
    checksSummary?: ProviderCheckSummary
  } | null
  linkedLinearIssue: string | null
  linkedGitLabMR: number | null
  linkedGitLabIssue: number | null
  linkedItems?: Worktree['linkedItems']
  comment: string
  isPinned: boolean
  isActive: boolean
  unread: boolean
  liveTerminalCount: number
  hasAttachedPty: boolean
  /** Lost-contact terminals are neither liveTerminalCount nor exited; current hosts send even zero, old hosts omit. */
  unverifiableTerminalCount?: number
  lastOutputAt: number | null
  preview: string
  status: RuntimeWorktreeStatus
  /** Optional discriminator for a working workspace; older clients fall back to ordinary working. */
  workingMode?: AgentWorkingMode
  /** The desktop sidebar dot, including failed/interrupted/unconfirmed; older hosts omit it. */
  sidebarStatus?: WorktreeStatus
  agents: RuntimeWorktreeAgentRow[]
  emptyChatAgentTypes?: AgentType[]
  /** See `Worktree.removing`; sent only to clients that advertise background removal. */
  removing?: true
  /** The owning host committed removal intent before publishing this row. */
  removalRecorded?: true
  /** See `GitWorktreeInfo.removalError`. */
  removalError?: string
  /** Host-derived workspace kinds. Missing defaultBranch retains reader guesses; other missing flags show the row.
   * Older hosts omit these facts. */
  defaultBranch?: boolean
  automationCreated?: true
  /** The bot this workspace is under (its workers made it, or it was handed to it). Old hosts omit it. */
  bot?: string
  /** A bot's own home folder, not a workspace of work. Old hosts omit it. */
  botHome?: true
  /** The automation's name when it made the row; older hosts send only `automationCreated`. */
  automationName?: string
  cliCreated?: true
  detachedHead?: true
  /** Other-client classification for this host’s own phone, which shares its filter setting. */
  desktopOtherClient?: true
  /** Set by a relaying desktop that created this workspace's environment from a recipe. */
  recipeEnvironment?: { name: string; destroys?: boolean }
  /** A listed multi-repo workspace's row covers this unused checkout, so lists skip it. Old hosts omit it. */
  idleCompanion?: true
}

export type RuntimeGitLocalBranches = {
  current: string | null
  branches: string[]
  committedAt?: Record<string, number>
  worktreePaths?: Record<string, string>
}

export type RuntimeSpeechModelSummary = {
  id: string
  label: string
  provider: 'local' | 'openai'
  sizeBytes: number | null
  recommended: boolean
  restoring?: true
  status: 'ready' | 'not-downloaded' | 'downloading' | 'extracting' | 'error'
  progress: number | null
}

export type RuntimeSpeechSetupState = {
  enabled: boolean
  selectedModelId: string
  dictationMode: 'toggle' | 'hold'
  /** Toggle plus hold-to-record is Auto. */
  dictationHoldToRecord: boolean
  /** Phones that recognize speech themselves clean their own text by this switch. */
  removeFillerWords: boolean
  /** Seconds of silence that end a tap-started dictation; null never. Absent from older hosts (60). */
  stopAfterSilenceSeconds?: number | null
  /** ...and spell these terms, repo terms first; absent from older hosts. */
  dictationTerms?: DictationTerm[]
  /** The computer's dictation language, 'auto' or a code; absent from older hosts. */
  dictationLanguage?: string
  /** What the selected model lets you pick, named in each language; absent when it takes none. */
  dictationLanguages?: { code: string; name: string }[]
  /** Deepgram's options, only while a Deepgram model is selected. */
  deepgram?: { smartFormat: boolean; profanityFilter: boolean }
  models: RuntimeSpeechModelSummary[]
}

export type RuntimeGitSwitchResult = { ok: true; branch: string; head?: string; warning?: string }

export type RuntimeGitCheckoutResult = {
  ok: true
  branch: string
}

/** A linked PR the host has no cached state for: it shows a badge but, like desktop, sits in the In progress lane. */
export const UNCACHED_LINKED_PR_STATE = 'unknown'

export type RuntimeWorktreeStatus = 'active' | 'working' | 'permission' | 'done' | 'inactive'

export type RuntimeWorktreeRecord = Worktree & {
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  lineage: WorktreeLineage | null
  workspaceLineage?: WorkspaceLineage | null
  /** A parent in another Orca store (worktree.show); older hosts omit it. */
  crossStoreLineage?: CrossStoreWorkspaceLineage | null
  git: GitWorktreeInfo
}

export type RuntimeWorktreeRemoveResult = RemoveWorktreeResult & {
  removed: boolean
  warning?: string
  /** Replied on acceptance because the caller runs inside the target; Orca stops it next, then deletes. */
  stopsCaller?: true
}

export type RuntimeWorktreePsResult = {
  worktrees: RuntimeWorktreePsSummary[]
  totalCount: number
  truncated: boolean
  /** Absent from hosts that predate the field; treat that scope as unverifiable. */
  hostScope?: RuntimeListingHostScope
  /** This host's store identity, so a reader of several hosts can join their cross-machine parents.
   *  Absent from older hosts. */
  installationId?: string
}

export type RuntimeRepoList = { repos: Repo[] }

export type RuntimeRepoSearchRefs = {
  namespace?: 'remote'
  refs: string[]
  refDetails?: BaseRefSearchResult[]
  truncated: boolean
}

export type RuntimeWorktreeListResult = {
  /** Only on request before VM cleanup. No proof from an older host means keep the VM. */
  vmCommitsOnRemotes?: true
  worktrees: RuntimeWorktreeRecord[]
  totalCount: number
  truncated: boolean
  /** Absent from hosts that predate the field; treat that scope as unverifiable. */
  hostScope?: RuntimeListingHostScope
}
