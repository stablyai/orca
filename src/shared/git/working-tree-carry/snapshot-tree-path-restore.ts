import type { WorkingTreeCarryGit } from './working-tree-change-carry'

/** Entry name to `<mode> <type> <oid>`. */
type TreeEntries = Map<string, string>

async function readTreeEntries(
  git: WorkingTreeCarryGit,
  root: string,
  tree: string | undefined
): Promise<TreeEntries> {
  const listing = tree ? await git(['ls-tree', '--full-tree', '-z', tree], root) : ''
  // Git output is decoded as UTF-8, so writing such a name back would rename the file.
  if (listing.includes('\uFFFD')) {
    throw new Error('A changed folder has a file name that is not valid UTF-8.')
  }
  const lines = listing.split('\0').filter((line) => line.length > 0)
  return new Map(
    lines.map((line) => {
      const tab = line.indexOf('\t')
      return [line.slice(tab + 1), line.slice(0, tab)]
    })
  )
}

function folderTree(entries: TreeEntries, name: string): string | undefined {
  const [, type, oid] = entries.get(name)?.split(' ') ?? []
  return type === 'tree' ? oid : undefined
}

/** Copy of `tree` with `paths` as they are in `baseTree`. Uses tree objects only, never an index. */
export async function restoreTreePaths(
  git: WorkingTreeCarryGit,
  root: string,
  tree: string | undefined,
  baseTree: string | undefined,
  paths: readonly string[]
): Promise<string> {
  const [entries, baseEntries] = await Promise.all([
    readTreeEntries(git, root, tree),
    readTreeEntries(git, root, baseTree)
  ])
  const pathsByFolder = new Map<string, string[]>()
  for (const path of paths) {
    const slash = path.indexOf('/')
    if (slash !== -1) {
      const folder = path.slice(0, slash)
      pathsByFolder.set(folder, [...(pathsByFolder.get(folder) ?? []), path.slice(slash + 1)])
      continue
    }
    const baseEntry = baseEntries.get(path)
    if (baseEntry) {
      entries.set(path, baseEntry)
    } else {
      entries.delete(path)
    }
  }
  for (const [folder, inner] of pathsByFolder) {
    const restored = await restoreTreePaths(
      git,
      root,
      folderTree(entries, folder),
      folderTree(baseEntries, folder),
      inner
    )
    entries.set(folder, `040000 tree ${restored}`)
  }
  const listing = [...entries].map(([name, entry]) => `${entry}\t${name}\0`).join('')
  // --missing: a partial clone may not have every object yet.
  return (await git(['mktree', '-z', '--missing'], root, listing)).trim()
}
