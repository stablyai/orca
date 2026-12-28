import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'
import type { WorkspaceAttachment } from '../worktree/types'
export function cnbAttachmentFromUrl(url: string | undefined): {
  linkedItems?: WorkspaceAttachment[]
} {
  if (!url?.startsWith('https://cnb.cool/') || /\s/.test(url)) {
    return {}
  }
  try {
    return { linkedItems: [parseWorkspaceReferenceUrl(url, 'cnb')] }
  } catch {
    return {}
  }
}
