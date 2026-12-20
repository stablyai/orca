export type GitUnstagedRename = { path: string; oldPath: string }
export type GitWorktreeChange = string | GitUnstagedRename

type StatusRow = {
  area?: string
  status?: string
  path: string
  oldPath?: string
}

// A modified row can also have an oldPath inherited from a staged rename.
export function worktreeChange({ path, oldPath, area, status }: StatusRow): GitWorktreeChange {
  return area === 'unstaged' && status === 'renamed' && oldPath ? { path, oldPath } : path
}

export function selectedWorktreeChanges(
  paths: readonly string[],
  entries: readonly StatusRow[]
): GitWorktreeChange[] {
  const renames = new Map<string, GitUnstagedRename>()
  for (const entry of entries) {
    const change = worktreeChange(entry)
    if (typeof change !== 'string') {
      renames.set(change.path, change)
    }
  }
  return paths.map((path) => renames.get(path) ?? path)
}

export function mapWorktreeChangePaths(
  change: GitWorktreeChange,
  map: (path: string) => string
): GitWorktreeChange {
  return typeof change === 'string'
    ? map(change)
    : { path: map(change.path), oldPath: map(change.oldPath) }
}

export function worktreeChangePath(change: GitWorktreeChange): string {
  return typeof change === 'string' ? change : change.path
}
