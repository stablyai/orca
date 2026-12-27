export type JjWorkspaceListEntry = {
  name: string
  /** Null for workspaces recorded before jj tracked their paths. */
  root: string | null
  /** True for the workspace jj resolves `@` to in the directory the listing ran in. */
  current: boolean
}

export const JJ_WORKSPACE_LIST_TEMPLATE =
  'json({"name" => name, "root" => root, "current" => current_workspace}) ++ "\\n"'

function readEntry(value: unknown): JjWorkspaceListEntry | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const name = 'name' in value ? value.name : undefined
  const root = 'root' in value ? value.root : undefined
  const current = 'current' in value ? value.current : undefined
  if (typeof name !== 'string' || typeof current !== 'boolean') {
    return null
  }
  if (root !== undefined && root !== null && typeof root !== 'string') {
    return null
  }
  return { name, root: typeof root === 'string' ? root : null, current }
}

/** Returns null when any line is not the expected shape, so callers never act on a partial listing. */
export function parseJjWorkspaceList(stdout: string): JjWorkspaceListEntry[] | null {
  const entries: JjWorkspaceListEntry[] = []
  for (const line of stdout.split('\n')) {
    if (line === '') {
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return null
    }
    const entry = readEntry(value)
    if (!entry) {
      return null
    }
    entries.push(entry)
  }
  return entries
}
