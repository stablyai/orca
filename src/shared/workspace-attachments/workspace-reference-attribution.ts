import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'

/** A self-hosted .../issues/N URL only the host can attribute (GitHub Enterprise or Gitea). */
export function isUnattributedSelfHostedIssueUrl(input: string): boolean {
  try {
    parseWorkspaceReferenceUrl(input)
    return false
  } catch {
    // Unattributed: only a Gitea hint makes it parse.
  }
  try {
    return parseWorkspaceReferenceUrl(input, 'gitea').type === 'issue'
  } catch {
    return false
  }
}
