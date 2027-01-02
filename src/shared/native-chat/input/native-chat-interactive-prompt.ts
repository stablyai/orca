import {
  parseNativeChatApprovalEnvelope,
  parseNativeChatFolderTrustEnvelope,
  parseNativeChatStartupMenuEnvelope
} from './approvals/native-chat-approval-envelope'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptIntent
} from '../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalApprovalSubject } from '../../agent-session/journal/agent-session-journal-approval-subject'
import { parseAskFromStatus, resolveNativeChatAsk } from './native-chat-ask'
import type { AskPrompt } from './questions/native-chat-ask-types'
import type { NativeChatMessage } from '../native-chat-types'
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isOpenCodeAgent } from '../../program-status/opencode-program-status'
import { parseOmpPlanReviewPrompt } from './questions/omp-plan-review-prompt'
import {
  approvalJournalDescription,
  approvalJournalOptionLabel,
  approvalJournalTitle,
  isCommandApproval,
  type NativeChatApprovalJournalSay
} from './approvals/native-chat-approval-journal-copy'

export type ChatApproval = {
  title: string
  displayName?: string
  /** The tool the agent asks to run, when its provider names it. */
  toolName?: string
  /** True when the approval asks to run a command, preserved across title translation. */
  isCommand?: boolean
  description?: string
  decisionReason?: string
  blockedPath?: string
  subject?: AgentJournalApprovalSubject
  detail?: string
  /** `declines`: the choice refuses the request (a deny), drawn as such. */
  options: { label: string; send: string; declines?: true; intent?: AgentJournalPromptIntent }[]
  /** The screen-read startup dialog envelope this card answers; the host writes a choice only while its screen still reads as it. */
  startupDialog?: string
  /** The terminal menu this card was read from; a choice is sent only while the screen still shows it. */
  screenMenu?: string
  /** No option is styled as the default: the agent's own consent choices are shown as equals. */
  neutralOptions?: true
}

/** A journal approval prompt as its card reads it; each option sends its id. */
export function chatApprovalFromJournal(
  body: AgentJournalApprovalItem,
  say: NativeChatApprovalJournalSay = sayNativeChatApprovalEnglish
): ChatApproval {
  const description = approvalJournalDescription(body, say)
  return {
    title: approvalJournalTitle(body, say),
    ...(body.displayName ? { displayName: body.displayName } : {}),
    ...(body.toolName ? { toolName: body.toolName } : {}),
    isCommand: isCommandApproval(body),
    ...(description ? { description } : {}),
    ...(body.decisionReason ? { decisionReason: body.decisionReason } : {}),
    ...(body.blockedPath ? { blockedPath: body.blockedPath } : {}),
    ...(body.subject ? { subject: body.subject } : {}),
    ...(body.detail ? { detail: body.detail } : {}),
    options: body.options.map((option) => ({
      label: approvalJournalOptionLabel(option, say),
      send: option.id,
      ...(option.intent ? { intent: option.intent } : {}),
      ...(option.intent?.startsWith('reject') ? { declines: true as const } : {})
    }))
  }
}

export type InteractivePromptCard =
  | { kind: 'question'; prompt: AskPrompt }
  | { kind: 'approval'; approval: ChatApproval }
  | null

/** English approval-card copy; desktop's translations fall back to it. */
export const NATIVE_CHAT_APPROVAL_COPY = {
  title: 'Allow {{value0}}?',
  allow: 'Allow',
  deny: 'Deny',
  allowForSession: 'Allow for this session',
  stop: 'Stop',
  yes: 'Yes',
  no: 'No',
  approvePlan: 'Approve plan',
  keepPlanning: 'Keep planning',
  applyFileChangesTitle: 'Apply file changes?',
  writeAccess: 'Write access: {{value0}}',
  runCommandTitle: 'Run a command?',
  approveActionTitle: 'Approve this action?',
  allowToolCallTitle: 'Allow this tool call?',
  planReviewTitle: 'Review proposed plan',
  planRefineHint: 'Refine plan closes the review so you can send what to change.',
  folderTrustTitle: 'Trust this folder?',
  folderTrustHint: 'The agent asks before it can read, edit and run files in this folder.',
  trustFolder: 'Trust folder',
  exit: 'Exit',
  startupMenuTitle: '{{value0}} is waiting for a choice in the terminal'
} as const

export type NativeChatApprovalSay = (
  id: keyof typeof NATIVE_CHAT_APPROVAL_COPY,
  values?: { value0: string }
) => string

export const sayNativeChatApprovalEnglish: NativeChatApprovalSay = (id, values) =>
  values
    ? NATIVE_CHAT_APPROVAL_COPY[id].replace('{{value0}}', () => values.value0)
    : NATIVE_CHAT_APPROVAL_COPY[id]

/** The card for the agent's approval envelope (OMP plan review included); never read from prose. */
export function parseApprovalFromStatus(
  interactivePrompt: string | undefined | null,
  agent?: string,
  say: NativeChatApprovalSay = sayNativeChatApprovalEnglish
): ChatApproval | null {
  const planReview = parseOmpPlanReviewPrompt(interactivePrompt)
  if (planReview) {
    return {
      title: say('planReviewTitle'),
      description: say('planRefineHint'),
      subject: { kind: 'plan', text: planReview.plan },
      options: planReview.options
    }
  }
  const folderTrust = parseNativeChatFolderTrustEnvelope(interactivePrompt)
  if (folderTrust) {
    return {
      startupDialog: interactivePrompt!,
      title: say('folderTrustTitle'),
      description: say('folderTrustHint'),
      options: [
        ...(folderTrust.trustSend
          ? [{ label: say('trustFolder'), send: folderTrust.trustSend }]
          : []),
        { label: say(folderTrust.escBack ? 'deny' : 'exit'), send: folderTrust.exitSend }
      ]
    }
  }
  const startupMenu = parseNativeChatStartupMenuEnvelope(interactivePrompt)
  if (startupMenu) {
    // Labels are the menu's own rows; with none the card only locks Send and opens the terminal.
    return {
      startupDialog: interactivePrompt!,
      neutralOptions: true,
      title: say('startupMenuTitle', { value0: formatAgentTypeLabel(agent) }),
      ...(startupMenu.description ? { description: startupMenu.description } : {}),
      options: startupMenu.choices
    }
  }
  const envelope = parseNativeChatApprovalEnvelope(interactivePrompt, agent)
  if (!envelope) {
    return null
  }
  return {
    title: say('title', { value0: envelope.tool }),
    ...(isCommandApproval({ title: envelope.tool, toolName: envelope.tool })
      ? { isCommand: true as const }
      : {}),
    detail: envelope.summary,
    options: [
      { label: say('allow'), send: envelope.allowSend },
      { label: say('deny'), send: envelope.denySend, declines: true }
    ]
  }
}

export function parseInteractivePrompt(
  interactivePrompt: string | undefined | null,
  toolName?: string,
  agent?: string,
  say?: NativeChatApprovalSay
): InteractivePromptCard {
  const prompt = parseAskFromStatus(interactivePrompt, toolName)
  if (prompt) {
    return { kind: 'question', prompt }
  }
  const approval = parseApprovalFromStatus(interactivePrompt, agent, say)
  return approval ? { kind: 'approval', approval } : null
}

/** One line naming what the agent waits on (a status pill's text), never the raw envelope JSON. */
export function interactivePromptLabel(
  interactivePrompt: string | undefined | null,
  toolName?: string,
  agent?: string,
  say?: NativeChatApprovalSay
): string | undefined {
  const card = parseInteractivePrompt(interactivePrompt, toolName, agent, say)
  if (card?.kind === 'approval') {
    return card.approval.title
  }
  return card?.prompt.questions[0]?.question || undefined
}

/** The program's own line for an approval it reports waiting on ('' without one); null when it reports none. */
export function programReportedApproval(
  status: Pick<AgentStatusEntry, 'state' | 'programStatus' | 'agentType'> | null | undefined
): string | null {
  const report = status?.programStatus
  return status?.state === 'waiting' &&
    !isOpenCodeAgent(status.agentType) &&
    report?.state === 'blocked' &&
    report.kind === 'permission'
    ? (report.message ?? '')
    : null
}

/** These can't collapse: a freed composer's Return would answer the prompt on the terminal screen. */
export function approvalHoldsComposer(
  approval: Pick<ChatApproval, 'startupDialog' | 'options'>
): boolean {
  return approval.startupDialog !== undefined || approval.options.length === 0
}

/** A live approval wins, then the live or unresolved transcript ask, so a parked selector cannot consume the next message as its answer. */
export function resolveNativeChatInteractivePromptCard(args: {
  interactivePrompt: string | undefined | null
  toolName?: string
  agent?: string
  /** From `programReportedApproval`; its choices are unknown, so the card only opens the terminal. */
  reportedApproval?: string | null
  /** Pass the command-boundary-trimmed messages so an ask abandoned via `/clear` stays gone. */
  messages: readonly NativeChatMessage[]
  transcriptSettled: boolean
  transcriptAsk?: AskPrompt | null
  say?: NativeChatApprovalSay
}): InteractivePromptCard {
  const statusCard = parseInteractivePrompt(
    args.interactivePrompt,
    args.toolName,
    args.agent,
    args.say
  )
  if (statusCard?.kind === 'approval') {
    return statusCard
  }
  // Codex's async questions come from the transcript, which knows which ones were answered.
  const liveAsk = statusCard?.prompt.replyAsMessage ? null : (statusCard?.prompt ?? null)
  if (!liveAsk && args.reportedApproval != null) {
    const say = args.say ?? sayNativeChatApprovalEnglish
    return {
      kind: 'approval',
      approval: {
        title: say('startupMenuTitle', { value0: formatAgentTypeLabel(args.agent) }),
        ...(args.reportedApproval ? { description: args.reportedApproval } : {}),
        options: []
      }
    }
  }
  const prompt = resolveNativeChatAsk({
    liveAsk,
    messages: args.messages,
    transcriptSettled: args.transcriptSettled,
    transcriptAsk: args.transcriptAsk
  })
  return prompt ? { kind: 'question', prompt } : null
}
