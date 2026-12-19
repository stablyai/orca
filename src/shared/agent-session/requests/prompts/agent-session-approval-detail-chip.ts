import { describeToolInput } from '../../../native-chat/tools/native-chat-tool-summary'
import { approvalDetailPreview } from './agent-session-approval-detail-preview'

/** A JSON input names its command or path; a file change, plan or command shows its first line. */
export function approvalDetailChip(detail: string): string {
  return /^\s*[[{]/.test(detail)
    ? describeToolInput(detail)
    : approvalDetailPreview(detail).split('\n')[0]
}
