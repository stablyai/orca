import { describeToolInput } from '../../../native-chat/tools/native-chat-tool-summary'
import { approvalDetailPreview } from './agent-session-approval-detail-preview'

/** A diff with no file above it: the approval's title names the file, so one line adds nothing. */
export function isUnlabeledDiffDetail(detail: string): boolean {
  return detail.startsWith('@@ ')
}

/** A JSON input names its command or path; a file change, plan or command shows its first line. */
export function approvalDetailChip(detail: string): string {
  if (isUnlabeledDiffDetail(detail)) {
    return ''
  }
  return /^\s*[[{]/.test(detail)
    ? describeToolInput(detail)
    : approvalDetailPreview(detail).split('\n')[0]
}
