import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'

/** A self-hosted issue or PR URL only the host can attribute (GitHub Enterprise or a Gitea subpath install). */
export function isUnattributedSelfHostedUrl(input: string): boolean {
  try {
    parseWorkspaceReferenceUrl(input)
    return false
  } catch {
    // Unattributed: only a Gitea hint makes it parse.
  }
  try {
    parseWorkspaceReferenceUrl(input, 'gitea')
    return true
  } catch {
    return false
  }
}
