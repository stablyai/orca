// Orca's own approval words reach the journal in English. A reader says them in its language only
// when the stored text (and, for an option, its id and intent) is exactly what Orca wrote; an
// agent's own title or option stays as the agent wrote it.
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '../../../agent-session/journal/agent-session-journal-types'
import { isPlanApprovalSubject } from '../../../agent-session/requests/prompts/agent-session-approval-subject'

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
    | 'writeStdinTitle'
    | 'writeStdinWhitespace'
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

export const CODEX_WRITE_STDIN_TITLE = 'Send input to a running terminal?'

const TITLE_COPY = new Map<string, JournalCopyId>([
  ['Review proposed plan', 'planReviewTitle'],
  ['Apply file changes?', 'applyFileChangesTitle'],
  ['Run a command?', 'runCommandTitle'],
  [CODEX_WRITE_STDIN_TITLE, 'writeStdinTitle'],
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
  // A lone newline can submit a prompt. Keep the original detail intact for the terminal.
  if (
    body.title === CODEX_WRITE_STDIN_TITLE &&
    !body.toolName &&
    !body.withoutCommand &&
    !description &&
    body.detail &&
    !body.detail.trim()
  ) {
    const visible = JSON.stringify(body.detail).replace(/\s/g, (character) =>
      character === ' ' ? '␠' : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
    )
    return say('writeStdinWhitespace', { value0: visible })
  }
  return body.title === 'Apply file changes?' && description?.startsWith(WRITE_ACCESS)
    ? say('writeAccess', { value0: description.slice(WRITE_ACCESS.length) })
    : description
}
