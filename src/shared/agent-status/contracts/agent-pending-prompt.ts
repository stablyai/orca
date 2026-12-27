import type { NativeChatApprovalOwnOption } from '../../native-chat/input/approvals/native-chat-approval-journal-copy'

export type PendingPromptOption = {
  id: string
  label: string
  description?: string
  /** Set when Orca worded the label, not the agent. For apps this host draws; never sent to the cloud. */
  own?: NativeChatApprovalOwnOption
}

/** Remote-answerable prompts; treat unknown future kinds as unsupported. */
export type PendingPrompt =
  | {
      kind: 'approval'
      promptId: string
      tool: string
      summary?: string
      options: PendingPromptOption[]
    }
  | {
      kind: 'question'
      promptId: string
      question: string
      header?: string
      options: PendingPromptOption[]
      byReply?: true
      outlivesTurn?: true
    }
  /** The agent is waiting on something only Orca's own views can answer. */
  | {
      kind: 'unsupported'
      promptId: string
      text?: string
      byReply?: true
      /** `text` lists choices by number, for the hint of apps this host draws. */
      numbered?: true
    }
