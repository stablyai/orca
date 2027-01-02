import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type { AgentJournalThreadGoal } from '../../journal/agent-session-journal-types'
import type { AgentSessionConversationCommand } from '../../conversation-context/agent-session-conversation-command'
import type { AgentSessionContextUsage } from '../../conversation-context/agent-session-context-usage'
import type { AgentSessionRecord } from '../../lifecycle/agent-session-record'
import type { AgentSessionRewindSupport } from '../../lifecycle/rewind/agent-session-rewind'
import type {
  AgentSessionFastModeState,
  AgentSessionFastModeSupport
} from '../../agent-session-wire'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import type { AgentChatPermissionMode } from '../../../agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionCapabilities } from '../../capabilities/agent-session-capabilities'

export type AgentSessionAcceptedInputSources = Partial<
  Record<
    'model' | 'effort' | 'ultracode' | 'fastMode' | 'serviceTier' | 'interactionMode',
    'saved' | 'seeded' | 'policy'
  >
>

/** Provider-reported choices and effective next-turn values. Additive read-only
 *  surface so older hosts can reject it without changing structured v1 writes. */
export type AgentSessionOptionsResult = {
  /** Provider these options belong to; absent from older hosts. */
  agent?: AgentSessionRecord['provider']
  /** Switch fence of `agent` (`0` for a known never-switched record). Absent from older hosts. */
  providerSwitchedAtFence?: number
  /** This host verified that account selection moves this chat with its history intact. */
  canSwitchAccount?: boolean
  /** Picking another of this host's saved Antigravity accounts moves this usage-limited chat to it.
   *  Separate from canSwitchAccount, which older phones offer for any agent. */
  canSwitchAntigravityAccount?: boolean
  accountUsage?: true
  /** Fresh host observation; absent means an older host or unknown conversation. */
  sessionNeverStarted?: boolean
  /** Saved conversation on this execution host, resolved from the record's own account store. */
  transcriptPath?: string
  rewind?: AgentSessionRewindSupport
  /** Whether this chat's agent copies its conversation natively; absent means unknown, never unsupported. */
  forkSupport?: 'unknown' | 'supported' | 'unsupported'
  conversationCommands?: readonly AgentSessionConversationCommand[]
  /** `/compact` takes instructions here; an older host omits this and refuses the field. */
  compactInstructions?: boolean
  /** Offer goal controls only with threadGoal support; current spans the whole journal, including unloaded pages. */
  threadGoal?: { current: AgentJournalThreadGoal | null; contextFloor?: AgentJournalCursor }
  /** Journal goal changed only by the agent's /goal; separate from threadGoal so older clients never offer host controls. */
  reportedThreadGoal?: { current: AgentJournalThreadGoal | null; contextFloor?: AgentJournalCursor }
  /** Present for sessions writing turn context facts; current takes each part from the whole journal, including unloaded pages. */
  contextUsage?: { current: AgentSessionContextUsage; contextFloor?: AgentJournalCursor }
  /** This session takes image attachments. Absent = unknown (an older host). */
  acceptsImages?: boolean
  /** Under `queue`, a mid-turn send cancels the running turn first. Absent = unknown (an older host). */
  steering?: AgentSessionCapabilities['steering']
  models: AgentSessionModelOption[]
  /** False means inventory is unknown; retain existing rows. Absent keeps older hosts' authoritative-list behavior. */
  modelsKnown?: false
  /** The `models` ids the agent's own finished listing names, excluding host-added rows and
   *  unverified launch-only rows. Absent: nothing verified, as from an older host. */
  listedModelIds?: string[]
  /** Session/account/transport support. Absent means unknown, never unsupported. */
  fastModeSupport?: AgentSessionFastModeSupport
  /** Permission modes blocked by the agent's managed policy on this session. Absent from older hosts or when unrestricted. */
  disallowedPermissionModes?: readonly AgentChatPermissionMode[]
  current: {
    /** Accepted input origins; an empty map excludes all display-only observations. */
    acceptedInputSources?: AgentSessionAcceptedInputSources
    model?: string
    /** Original selector when the saved choice is shown as a model and a separate effort. */
    savedModelSelector?: string
    /** Legacy hosts may include an answer model; clients ignore it when presenting selection. */
    reportedModel?: string
    /** The current child runs this provider fallback in place of `model`; display only, never sent. */
    fallbackModel?: string
    /** A model observed alongside the selection. Older clients treat fallbackModel as a picker value. */
    answeringModel?: string
    effort?: string
    /** Child-scoped actual for display only; effort remains accepted raw input. */
    reportedEffort?: string
    /** Claude's Ultracode, beside the level; a legacy `ultracode` effort means Extra high with it on. */
    ultracode?: boolean
    /** Canonical preference for the next turn. Explicit false is meaningful. */
    fastMode?: boolean
    /** Next-turn service tier id where the model lists `serviceTiers`; `default` is standard. */
    serviceTier?: string
    /** Present only on hosts offering native Build/Plan; display alone is not accepted intent. */
    interactionMode?: 'default' | 'plan'
    /** The permission mode a start runs now; absent from a host or agent with no picker. */
    permissionMode?: string
    /** Current startup report or accepted fresh-turn policy: null means reported but not a named Orca mode. */
    reportedPermissionMode?: string | null
    /** Provider-reported effective routing, distinct from the next-turn preference. */
    fastModeState?: AgentSessionFastModeState
    /** Values actually reported by the provider, beyond acceptance alone. Older hosts omit this, preserving unconfirmed values. */
    confirmed?: readonly string[]
    /** Catalog-supplied values, outside chat intent/provider reports; absent from older hosts, whose answers retain their prior interpretation. */
    defaulted?: readonly ('model' | 'effort')[]
  }
}
