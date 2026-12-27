import type { GitStatusEntry } from './git-status-types'

// A staged diff reads its left side from HEAD:<oldPath ?? path>, so only a staged rename has a source.
export function stagedRenameSource(entry: GitStatusEntry | undefined): string | undefined {
  return entry?.area === 'staged' && entry.status === 'renamed' ? entry.oldPath : undefined
}
