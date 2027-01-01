// Orca's own approval words reach the journal in English. A reader says them in its language only
// when the stored text (and, for an option, its id and intent) is exactly what Orca wrote; an
// agent's own title or option stays as the agent wrote it.
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '../../../agent-session/journal/agent-session-journal-types'
import { isPlanApprovalSubject } from '../../../agent-session/requests/prompts/agent-session-approval-subject'
import { isCommandToolName } from '../../tools/native-chat-tool-activity'

export type NativeChatApprovalJournalSay = (
  id:
    | 'title'
    | 'allow'
    | 'deny'
    | 'allowForSession'
    | 'stop'
    | 'approvePlan'
    | 'keepPlanning'
    | 'yes'
    | 'no'
    | 'planReviewTitle'
    | 'applyFileChangesTitle'
    | 'writeAccess'
    | 'runCommandTitle'
    | 'approveActionTitle'
    | 'allowToolCallTitle',
  values?: { value0: string }
) => string

type JournalCopyId = Parameters<NativeChatApprovalJournalSay>[0]

/** An option Orca itself worded. */
export type NativeChatApprovalOwnOption = Extract<
  JournalCopyId,
  'allow' | 'deny' | 'allowForSession' | 'stop' | 'approvePlan' | 'keepPlanning' | 'yes' | 'no'
>

const optionKey = (id: string, intent: string | undefined, label: string): string =>
  `${id}\u0000${intent ?? ''}\u0000${label}`

// Claude's prompt and plan review, Codex's (an MCP cancel reads as Deny), and Pi's confirm.
const OPTION_COPY = new Map<string, NativeChatApprovalOwnOption>([
  [optionKey('allow', 'allow_once', 'Allow'), 'allow'],
  [optionKey('allowForSession', 'allow_always', 'Allow for this session'), 'allowForSession'],
  [optionKey('deny', 'reject_once', 'Deny'), 'deny'],
  [optionKey('allow', 'allow_once', 'Approve plan'), 'approvePlan'],
  [optionKey('deny', 'reject_once', 'Keep planning'), 'keepPlanning'],
  [optionKey('accept', 'allow_once', 'Allow'), 'allow'],
  [optionKey('acceptForSession', 'allow_always', 'Allow for this session'), 'allowForSession'],
  [optionKey('decline', 'reject_once', 'Deny'), 'deny'],
  [optionKey('cancel', undefined, 'Stop'), 'stop'],
  [optionKey('cancel', 'reject_once', 'Deny'), 'deny'],
  [optionKey('yes', 'allow_once', 'Yes'), 'yes'],
  [optionKey('no', 'reject_once', 'No'), 'no']
])

const TITLE_COPY = new Map<string, JournalCopyId>([
  ['Review proposed plan', 'planReviewTitle'],
  ['Apply file changes?', 'applyFileChangesTitle'],
  ['Run a command?', 'runCommandTitle'],
  ['Approve this action?', 'approveActionTitle'],
  ['Allow this tool call?', 'allowToolCallTitle']
])

const WRITE_ACCESS = 'Write access: '

export const approvalJournalOwnOption = (option: AgentJournalPromptOption) =>
  OPTION_COPY.get(optionKey(option.id, option.intent, option.label))

export function approvalJournalOptionLabel(
  option: AgentJournalPromptOption,
  say: NativeChatApprovalJournalSay
): string {
  const id = approvalJournalOwnOption(option)
  return id ? say(id) : option.label
}

export function approvalJournalTitle(
  body: AgentJournalApprovalItem,
  say: NativeChatApprovalJournalSay
): string {
  const { title, toolName } = body
  if (toolName && title === `Allow ${toolName}?`) {
    return say('title', { value0: toolName })
  }
  const id = TITLE_COPY.get(title)
  return id && (id !== 'planReviewTitle' || isPlanApprovalSubject(body.subject)) ? say(id) : title
}

export function approvalJournalDescription(
  body: AgentJournalApprovalItem,
  say: NativeChatApprovalJournalSay
): string | undefined {
  const { description } = body
  return body.title === 'Apply file changes?' && description?.startsWith(WRITE_ACCESS)
    ? say('writeAccess', { value0: description.slice(WRITE_ACCESS.length) })
    : description
}

/** True when a journal approval asks to run a command, checked before its title is translated. */
export function isCommandApproval(
  body: Pick<AgentJournalApprovalItem, 'title' | 'toolName' | 'subject'>
): boolean {
  if (isPlanApprovalSubject(body.subject)) {
    return false
  }
  return (
    (body.toolName !== undefined && isCommandToolName(body.toolName)) ||
    TITLE_COPY.get(body.title) === 'runCommandTitle' ||
    (body.toolName === undefined && isCommandToolName(body.title))
  )
}
