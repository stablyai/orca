import type { BotTidyUpNote } from '../bots/soul-memory/bot-tidy-up'
import type { LookAroundOffNote, TidyUpOffNote } from '../bots/look-around/bot-look-around-off-note'
import type { TookOverNotice } from './took-over-notice'
import type { NativeChatJournalRowFields } from './native-chat-steer-marks'
import type {
  NativeChatBotCardFields,
  NativeChatBotMessageCardFields
} from './bot-cards/native-chat-bot-card-fields'
import type { AgentSessionForkedFromMark } from '../agent-session/conversation-naming/agent-session-fork-name'
import type { AgentSessionHarnessSwitchRow } from '../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionProviderContextBoundary } from '../agent-session/conversation-context/agent-session-provider-context'
// IPC-serializable conversation contract: plain JSON only, no classes/Maps/Dates. Sources prefer transcripts, then hooks,
// then degraded scrollback.

import type {
  AgentSessionBackgroundTask,
  AgentSessionBackgroundTaskRunState
} from '../agent-session/background-tasks/agent-session-background-task-wire'
import type { AgentSessionTokenUsage } from '../agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionOrcaStop } from '../agent-session/lifecycle/stopping/agent-session-orca-stop'
import type { AgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'
import type {
  AgentJournalBoundedPayload,
  AgentJournalMessageSendMode,
  AgentJournalMessageState,
  AgentJournalPosition,
  AgentJournalToolCallEnding,
  AgentJournalToolCallState
} from '../agent-session/journal/agent-session-journal-types'
import type { AgentType } from '../agent-status/contracts/agent-status-types'
import type { NativeChatToolCallBlockMetadata } from './tools/native-chat-tool-identity'
import type {
  AgentJournalAutomationSavedItem,
  AgentJournalWaitEndedItem,
  AutomationRunNotStartedRow
} from '../agent-journal-orca-card-items'
import type { AutomationRunMessage } from '../automations/automation-run-message'
import type { BotItemOwner } from '../bots/items/bot-item-owner'
import type { WaitEnding } from '../automation-once'
import type { BotAutomationFacts } from '../bots/automations/bot-automation-rows'
import type { AgentMessageSource } from '../agent-session/journal/agent-session-message-source'
import type { ConnectorMessageAsker } from '../connector-message-asker'
import type { PersonTypist } from '../agent-session/journal/agent-journal-typed-by'
import type { BotItemNoteItem, BotItemNoteView } from '../bots/items/bot-item-note'
import type { BotContextNote } from '../bots/turns/bot-context-note'
import type { AutomationResultNote } from '../bots/automations/bot-automation-result-note'

export const NATIVE_CHAT_SOURCES = ['transcript', 'hook', 'scrape'] as const
export type NativeChatSource = (typeof NATIVE_CHAT_SOURCES)[number]

/** Higher source authority wins deduplication of the same turn. */
export const NATIVE_CHAT_SOURCE_PRIORITY: Record<NativeChatSource, number> = {
  transcript: 3,
  hook: 2,
  scrape: 1
}

export const NATIVE_CHAT_ROLES = ['user', 'assistant', 'tool', 'reasoning', 'system'] as const
export type NativeChatRole = (typeof NATIVE_CHAT_ROLES)[number]

export type NativeChatTextBlock = {
  type: 'text'
  text: string
  /** Optional journal display hints; readers narrow only the values they know. */
  presentation?: string
  contextClear?: AgentSessionProviderContextBoundary
  tone?: string
  /** Optional structured detail for an otherwise ordinary fallback line. */
  providerFrame?: {
    provider: string
    kind: string
    payload: AgentJournalBoundedPayload
  }
  /** On a status line that reports a failure: what failed, typed. */
  failure?: AgentSessionFailureFact
  /** Host also published live retry activity for this root retry row; transcript hides it. */
  liveRetryShown?: true
  /** On a CI result line: when Orca recorded the result, shown as the line's time. */
  ciResultAt?: number
  /** On the line about a reply Orca's own stop cut off: why, and the turn it cut. */
  orcaStop?: AgentSessionOrcaStop & { turnItemId?: string }
  /** On the "Forked from" divider: the source chat it links to. */
  forkedFrom?: AgentSessionForkedFromMark
  /** On a harness-switched divider: which harnesses the chat switched between. */
  harnessSwitch?: AgentSessionHarnessSwitchRow
  compaction?: { tokensBefore?: number; tokensAfter?: number; idle?: true }
  /** On a usage-limit line: the turn the limit ended, which its Continue picks up. */
  usageLimitTurnItemId?: string
  /** On an automation's result note: the run and its result. */
  automationResult?: AutomationResultNote
  /** Set by the list projection: a later /clear means this unread note will never reach the agent. */
  automationResultCleared?: true
  /** A turn that carried an edited SOUL.md or MEMORY.md to a bot; read with `readBotContextNote`. */
  botContext?: BotContextNote
  /** A tidy-up changed the bot's memory: the line offers its summary. */
  tidyUp?: BotTidyUpNote
  /** Failed looks turned Look around off: the line says how many. */
  lookAroundOff?: LookAroundOffNote
  /** Failed tidy-ups turned Tidy-up off: the line says how many and the last error. */
  tidyUpOff?: TidyUpOffNote
} & NativeChatBotCardFields

/** Tool arguments remain unknown because provider shapes differ; renderers preview the serialized payload. */
export type NativeChatToolCallBlock = NativeChatToolCallBlockMetadata & {
  type: 'tool-call'
  name: string
  input: unknown
  /** Provider-supplied identity within this item stream; absent on legacy transcripts and peers. */
  callId?: string
  /** Provider lifecycle when the structured app-server path can supply it. */
  state?: AgentJournalToolCallState
  /** See the journal tool-call item: read with `state` through `agentJournalToolCallLifecycle`. */
  endedAs?: AgentJournalToolCallEnding
}

/** One resolved hunk from a provider's edit result, carrying true file ranges. */
export type NativeChatEditPatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** Signed unified rows, as the provider emitted them. */
  lines: string[]
}

/** One file in a multi-file edit result, such as Claude Code's `bashEditDiff.files[]`. */
export type NativeChatEditPatchFile = {
  filePath: string
  hunks: NativeChatEditPatchHunk[]
  /** Set when later rows were dropped: the line counts of this file's edit. */
  cut?: { added: number; removed: number }
}

/** Provider-resolved file hunks: Claude attaches them to results; Codex resolves ranges in its patch before sending. */
export type NativeChatEditPatch = {
  filePath?: string
  hunks: NativeChatEditPatchHunk[]
  /** Multi-file edits use `files`; single-file providers keep `filePath` + `hunks`. */
  files?: NativeChatEditPatchFile[]
  /** Files Claude counted beyond the ones listed in `files`. */
  moreFiles?: number
  /** Set when later rows were dropped: the line counts of the whole edit. */
  cut?: { added: number; removed: number }
}

/** The result returned to the agent for a prior tool call. */
export type NativeChatToolResultBlock = {
  type: 'tool-result'
  output: string
  isError?: boolean
  /** The call this result answers, when the producer knows it; otherwise pairing is positional. */
  callId?: string
  /** Present only for edit tools whose result reported resolved hunks. */
  editPatch?: NativeChatEditPatch
  /** The journal item to fetch when `output` is only a head of what the tool returned. */
  fullOutputItemId?: string
  incompletePrEvidence?: true
}

/** Local path or remote URL, exactly one populated; optional alt text. */
export type NativeChatImageRefBlock = {
  type: 'image-ref'
  path?: string
  url?: string
  alt?: string
}

/** Collapse in-flight provider states to working. idle means existing but inactive; unverifiable means contact lost without proof of exit
 * (docs/agents-md-refs/ssh-execution-boundary.md). */
export const NATIVE_CHAT_SUBAGENT_STATES = [
  'working',
  'idle',
  'completed',
  'failed',
  'stopped',
  'unverifiable'
] as const
export type NativeChatSubagentState = (typeof NATIVE_CHAT_SUBAGENT_STATES)[number]

/** One child agent in a spawn group. */
export type NativeChatSubagentEntry = {
  /** Provider's child id (Codex: the child thread id). The roster key. */
  id: string
  /** Row label — the provider's task name, disambiguated by ordinal on collision. */
  label: string
  state: NativeChatSubagentState
  /** Latest total tokens the provider reported FOR THIS CHILD, never a running sum. */
  tokens?: number
  /** Epoch ms the child's latest run started; a resumed child restarts it. */
  startedAt?: number
  /** Epoch ms the entry latched terminal. */
  settledAt?: number
  /** Time its earlier runs worked (a follow-up wakes a finished child): its duration then covers
   *  every run, as its tokens do. */
  earlierRunsMs?: number
  /** The child's role (Claude's `subagent_type`), when it has one. */
  agentType?: string
  model?: string
  /** Reasoning effort, in the provider's own words. */
  effort?: string
  /** The tool it is running now; only while it works. */
  operation?: NativeChatSubagentOperation
  /** The newest thing it said; once settled, its result. */
  lastMessage?: string
}

export type NativeChatSubagentOperation = { toolName: string; input?: string }

/** Provider-neutral roster revised in place by Claude/Codex activity. */
export type NativeChatSubagentGroupBlock = {
  type: 'subagent-group'
  /** Stable group key — the parent turn that spawned these children. */
  groupId: string
  agents: NativeChatSubagentEntry[]
}

/** Individual subagent row revised at its spawn position. Readers derive sibling groups from groupId/parentId; no row lists them together. */
export type NativeChatSubagentBlock = NativeChatSubagentEntry & {
  type: 'subagent'
  /** The turn that spawned it: siblings with the same key draw together. */
  groupId: string
  /** The subagent that spawned it. Absent ⇒ the session's own agent did. */
  parentId?: string
  /** The provider's id for the run `state` describes. Absent when the provider names none. */
  run?: string
  /** `stop-acknowledged`: stopped because the agent accepted a Stop, not because the child
   *  reported its own end; that run's own ending may still replace it. */
  outcomeBasis?: 'stop-acknowledged'
  /** Told to outlive the turn that spawned it. */
  background?: true
}

/** Durable provider task row, revised in place from lifecycle frames. Shell/workflow/monitor tasks are distinct from subagent rosters.
 * Failures change state on the same row rather than becoming separate red error rows. */
export type NativeChatBackgroundTaskBlock = {
  type: 'background-task'
  /** Provider task id — the row key, stable across a resume. */
  taskId: string
  kind: AgentSessionBackgroundTask['kind']
  /** Display name: the provider's description, else the identity it reported. */
  label: string
  /** Run state, in the vocabulary the background-tasks strip already renders. */
  state: AgentSessionBackgroundTaskRunState
  /** Structural link used to co-locate the task with its spawning call; transcript rows have no separate parent relationship. */
  parentToolUseId?: string
  /** The provider's own sentence about the outcome, when it sent one. */
  summary?: string
  /** The provider's error text, when it reported one apart from the summary. */
  error?: string
  /** Where the provider wrote the task's output. */
  outputFile?: string
  /** Latest total tokens the provider reported FOR THIS TASK. */
  tokens?: number
  /** A workflow run's agents that a usage limit stopped; its state can still read as done. */
  usageLimitedAgents?: number
  /** Turn receiving the quota-stopped run's notice. The task row itself stays on its launch turn. */
  usageLimitTurnItemId?: string
  startedAt?: number
  /** Epoch ms the row latched terminal. */
  settledAt?: number
}

export type NativeChatBlock =
  | NativeChatTextBlock
  | NativeChatToolCallBlock
  | NativeChatToolResultBlock
  | NativeChatImageRefBlock
  | NativeChatSubagentGroupBlock
  | NativeChatSubagentBlock
  | NativeChatBackgroundTaskBlock

/** Structured rows preserve journal producer linkage; terminal-backed rows omit it. */
export type NativeChatMessage = NativeChatJournalRowFields & {
  /** Client projection: this answer preceded a goal check grouped into its goal row. */
  goalCheckAnswer?: true
  /** Client projection: the original Claude invocation behind a shortened skill name. */
  skillInvocation?: { name: string; args: string }
  /** The journal turn a structured row belongs to; absent when it has none or the host states none. */
  turnItemId?: string
  /** The journal revision a structured row was saved at: a save bumps it, live text keeps it. */
  journalRevision?: number
  /** Stable dedup/list identity across re-reads and appends. */
  id: string
  role: NativeChatRole
  blocks: NativeChatBlock[]
  /** Epoch ms; null when unavailable (e.g. scrape). */
  timestamp: number | null
  source: NativeChatSource
  /** Optional provider row cursor; split projections share it for whole-row paging. */
  transcriptOffset?: number
  /** Canonical display position; siblings in one record share it and number by transcriptOrderIndex. */
  transcriptOrder?: number
  transcriptOrderIndex?: number
  /** Model id that produced an assistant response, as the provider API names it. */
  model?: string
  /** The agent's provider that served `model`, where the agent records one. */
  provider?: string
  /** On assistant responses whose accounting reflects the prompt the model read. */
  usage?: AgentSessionTokenUsage
  /** Explicit turn key overrides differing ids for turn deduplication. */
  turnId?: string
  /** Provider conversation-tree predecessor id; older hosts omit it. */
  parentId?: string
  /** How a user message was delivered when it was not an ordinary prompt. */
  sentAs?: AgentJournalMessageSendMode
  /** Its text was shortened to fit the copy sent to this client; the host keeps it whole. */
  shortened?: true
  /** The journal row's own lifecycle; absent means unknown, never live. */
  state?: AgentJournalMessageState
  /** Host clock when the row's message was seen to end; absent when no end was seen live. */
  completedAt?: number
  /** On a conversation command the user sent, such as `/compact`: the command it names. */
  command?: { name: string }
  /** On a user-role message another agent sent through Orca: who, as the journal recorded it. */
  from?: AgentMessageSource
  /** On a user-role message Orca delivered from a connector: who asked and where, for its tag. */
  asker?: ConnectorMessageAsker
  /** On a person's message typed on a paired computer under a named account; drawn only when that is
   *  not the viewer (`typistOtherThanViewer`). */
  typist?: PersonTypist
  /** Owning bot preserved when an item-mail card was edited before sending. */
  itemOwner?: BotItemOwner
  /** What the chat draws in place of its text, which stays the readable form copy and titles use:
   *  a Slack message's markup as Slack shows it (see `slackMarkupShownText`). Display only. */
  drawnMarkdown?: string
  /** On Orca's own turn to a bot it just created: a notice row, never the person's bubble. On an
   *  owner's card answer: nothing, since the card shows its receipt. On Orca's turn handing the bot a
   *  workspace: a divider, and the owner's goal as their words. */
  orcaNotice?: 'bot-created' | 'card-answer' | 'took-over'
  restartContinuation?: true
  /** Beside `took-over`: what its divider and goal show. */
  tookOver?: TookOverNotice
  /** On a bot automation run's message: the run, drawn as the automation's row, never the person's. */
  automationRun?: AutomationRunMessage
  /** Projected creation fact, never a user turn or provider input. */
  agentStartDispatchId?: string
  agentStart?: true
  /** Display-only: the items the chat's link line next to this start tied the worker to. */
  agentStartItems?: readonly BotItemNoteItem[]
  /** Projected fact: this chat's agent created or edited an automation; drawn as its card. */
  automationSaved?: Omit<AgentJournalAutomationSavedItem, 'kind'>
  /** On a wait's creation row: how it ended, read from its run or ended card in this chat. */
  savedWaitEnded?: WaitEnding
  /** With savedWaitEnded: the rules the wait had when it ended, which an edit may have changed. */
  savedWaitEndedOn?: BotAutomationFacts['on']
  /** Projected fact: a wait this chat's bot kept has ended; drawn as its card. */
  waitEnded?: Omit<AgentJournalWaitEndedItem, 'kind'>
  /** Projected fact: a bot automation run no chat took; drawn as its Couldn't start row. */
  automationRunNotStarted?: AutomationRunNotStartedRow
  /** Projected fact: item changes; drawn as one quiet item line, or the owner's comment. */
  botItemNote?: BotItemNoteView
  /** On a creation fact: the agent was launched on its own, not started as a supervised worker. */
  agentHandoff?: true
  /** On a worker's creation fact: a message continued a finished worker, in its reopened conversation or a fresh one. */
  agentFollowUp?: 'reopened' | 'fresh'
  /** Accepted but not yet handed to the agent: drawn after everything the agent has done. */
  queued?: true
  /** Client-only terminal echo placement relative to the current streaming reply. */
  pendingSend?: 'active' | 'queued'
  /** Client-derived submission facts; never persisted and independent of transcript placement. */
  deliveryState?: 'pending' | 'unknown'
  queuedMessageId?: string
  /** A person's steer the host holds, under `queuedMessageId`, until the running turn takes it in:
   *  drawn as sent, though still queued, and read by a question card as its queue card. */
  steers?: true
  /** Unsent rows belong to no turn. Draw at journal position, or after the conversation when unplaced. */
  unsent?: true
  /** This client's send, made while the chat read Stopping, that the host has not recorded yet. */
  sentWhileStopping?: true
  /** Unrecorded client send awaiting explicit Retry; host holds nothing, so it cannot wait behind a turn. */
  awaitsRetry?: true
  /** Withdrawn sends have no rail tick because the host conversation outline excludes them. */
  stoppedBeforeStart?: true
  /** Structured journal ordering outranks timestamps; terminal transcripts omit it and worker reads strip it. */
  journalPosition?: AgentJournalPosition
  /** Newest absorbed tool row’s position; the folded row still sorts by its own position. */
  foldedJournalPosition?: AgentJournalPosition
  /** Private presentation row; raw host messages never publish this fold-only marker. */
  unpairedToolResults?: true
  /** Presentation only: drawn inside the row with this id, about the same Dispatch or run. */
  mergedInto?: string
  /** Presentation only: the earlier rows this one stands for (`mergedInto` it), newest first. */
  mergedEvents?: readonly NativeChatMessage[]
} & NativeChatBotMessageCardFields

/** Split reasoning and its answer share the provider's row identity. */
export function nativeChatSemanticRowId(message: NativeChatMessage): string {
  return message.role === 'reasoning' && message.id.endsWith(':reasoning')
    ? message.id.slice(0, -':reasoning'.length)
    : message.id
}

export const NATIVE_CHAT_TURN_LIFECYCLE_STATES = ['working', 'completed', 'interrupted'] as const
export type NativeChatTurnLifecycleState = (typeof NATIVE_CHAT_TURN_LIFECYCLE_STATES)[number]

export const NATIVE_CHAT_INTERRUPTED_STATUS_TEXT = 'Conversation interrupted'

/** Replay-safe provider completion/interruption evidence recovered from transcripts, unlike assistant prose. */
export type NativeChatTurnLifecycle = {
  state: NativeChatTurnLifecycleState
  /** Stable provider id when available, otherwise the JSONL record position. */
  turnId: string
  /** Provider timestamp; null only when the transcript omitted one. */
  timestamp: number | null
}

export const NATIVE_CHAT_SESSION_STATUSES = [
  'loading',
  'ready',
  'working',
  'empty',
  'error'
] as const
export type NativeChatSessionStatus = (typeof NATIVE_CHAT_SESSION_STATUSES)[number]

export type NativeChatSession = {
  messages: NativeChatMessage[]
  status: NativeChatSessionStatus
  /** Provider conversation id; null until reported while the view shows live hooks and later backfills. */
  sessionId: string | null
  agent: AgentType
  /** Human-readable error when `status === 'error'`. */
  error?: string
}

export function isTextBlock(block: NativeChatBlock): block is NativeChatTextBlock {
  return block.type === 'text'
}

export function isToolCallBlock(block: NativeChatBlock): block is NativeChatToolCallBlock {
  return block.type === 'tool-call'
}

export function isToolResultBlock(block: NativeChatBlock): block is NativeChatToolResultBlock {
  return block.type === 'tool-result'
}

/** Provider-authored Claude interruptedMessageId/Codex turn_aborted rows abandon in-flight tool calls without results. */
export function isInterruptedStatusMessage(message: NativeChatMessage): boolean {
  return (
    message.role === 'system' &&
    message.blocks.some(
      (block) => block.type === 'text' && block.text === NATIVE_CHAT_INTERRUPTED_STATUS_TEXT
    )
  )
}

export function isImageRefBlock(block: NativeChatBlock): block is NativeChatImageRefBlock {
  return block.type === 'image-ref'
}

export function isSubagentGroupBlock(
  block: NativeChatBlock
): block is NativeChatSubagentGroupBlock {
  return block.type === 'subagent-group'
}

export function isSubagentBlock(block: NativeChatBlock): block is NativeChatSubagentBlock {
  return block.type === 'subagent'
}

export function isBackgroundTaskBlock(
  block: NativeChatBlock
): block is NativeChatBackgroundTaskBlock {
  return block.type === 'background-task'
}
