import { describeToolInput } from '../../../native-chat/tools/native-chat-tool-summary'
import { approvalDetailPreview } from './agent-session-approval-detail-preview'

/** A JSON input names its command or path; a file change, plan or command shows its first line.
 *  Empty for a bare diff, whose file the title names. */
export function approvalDetailChip(detail: string): string {
  if (/^\s*[[{]/.test(detail)) {
    return describeToolInput(detail)
  }
  const [line] = approvalDetailPreview(detail).split('\n')
  return line.startsWith('@@ ') ? '' : line
}
