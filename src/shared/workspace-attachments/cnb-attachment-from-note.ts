import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'
import type { WorkspaceAttachment } from '../worktree/types'
export function cnbAttachmentFromNote(note: string | undefined): {
  linkedItems?: WorkspaceAttachment[]
} {
  if (!note?.startsWith('https://cnb.cool/') || /\s/.test(note)) {
    return {}
  }
  try {
    return { linkedItems: [parseWorkspaceReferenceUrl(note, 'cnb')] }
  } catch {
    return {}
  }
}
