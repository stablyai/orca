export type GitUnstagedRename = { path: string; oldPath: string }
export type GitWorktreeChange = string | GitUnstagedRename

type StatusRow = {
  area?: string
  status?: string
  path: string
  oldPath?: string
}

// A modified row can also have an oldPath inherited from a staged rename.
function renamedFrom({ area, status, oldPath }: StatusRow): string | undefined {
  return area === 'unstaged' && status === 'renamed' ? oldPath : undefined
}

export function worktreeChange(entry: StatusRow): GitWorktreeChange {
  const oldPath = renamedFrom(entry)
  return oldPath ? { path: entry.path, oldPath } : entry.path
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

// Older hosts can accept the destinations and leave their sources unstaged. Do not auto-commit half a move.
export function unstagedRenameSource(
  before: readonly StatusRow[],
  after: readonly StatusRow[]
): string | undefined {
  const sources = new Set<string>()
  for (const entry of before) {
    const source = renamedFrom(entry)
    if (source) {
      sources.add(source)
    }
  }
  if (sources.size === 0) {
    return undefined
  }
  for (const entry of after) {
    const source =
      entry.area === 'unstaged' && entry.status === 'deleted' ? entry.path : renamedFrom(entry)
    if (source && sources.has(source)) {
      return source
    }
  }
  return undefined
}

export function worktreeChangePath(change: GitWorktreeChange): string {
  return typeof change === 'string' ? change : change.path
}

type GitStageParams = { filePaths: GitWorktreeChange[]; renames?: GitUnstagedRename[] }

export function gitStageParams(changes: GitWorktreeChange[]): GitStageParams {
  const renames = changes.filter((change) => typeof change !== 'string')
  // Keep legacy destinations unless an older host would turn a literal backslash into a separator.
  if (!renames.length || renames.some(({ path }) => path.includes('\\'))) {
    return { filePaths: changes }
  }
  return { filePaths: changes.map(worktreeChangePath), renames }
}

export function stageRequestChanges({ filePaths, renames }: GitStageParams): GitWorktreeChange[] {
  if (!renames?.length) {
    return filePaths
  }
  const byPath = new Map(renames.map((rename) => [rename.path, rename]))
  return filePaths.map((path) => (typeof path === 'string' ? (byPath.get(path) ?? path) : path))
}
