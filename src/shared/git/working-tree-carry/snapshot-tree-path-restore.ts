import type { WorkingTreeCarryGit } from './working-tree-change-carry'

// Why: old Git needs a committer identity for temporary commits; -c crosses WSL where env doesn't.
export const CARRY_IDENTITY = ['-c', 'user.name=Orca', '-c', 'user.email=orca@localhost']

/** Entry name to `<mode> <type> <oid>`. */
type TreeEntries = Map<string, string>

// --missing: a partial clone may not have every object yet.
async function writeTree(git: WorkingTreeCarryGit, root: string, listing: string): Promise<string> {
  return (await git(['mktree', '-z', '--missing'], root, listing)).trim()
}

async function readTreeEntries(
  git: WorkingTreeCarryGit,
  root: string,
  tree: string | undefined
): Promise<TreeEntries> {
  const listing = tree ? await git(['ls-tree', '--full-tree', '-z', tree], root) : ''
  // Git output is decoded as UTF-8; a name that did not survive it would come back renamed.
  if (listing.includes('\uFFFD')) {
    const original = (await git(['rev-parse', `${tree}^{tree}`], root)).trim()
    if ((await writeTree(git, root, listing)) !== original) {
      throw new Error('A changed folder has a file name that is not valid UTF-8.')
    }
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

/** Copy of `tree` with `paths` as they are in `baseTree`, or null when nothing is left in it.
 *  Uses tree objects only, never an index. `listsEveryAddition`: `paths` names all that `baseTree` lacks. */
async function restoreTreePaths(
  git: WorkingTreeCarryGit,
  root: string,
  tree: string | undefined,
  baseTree: string | undefined,
  paths: readonly string[],
  listsEveryAddition: boolean
): Promise<string | null> {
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
    if (listsEveryAddition && !folderTree(baseEntries, folder)) {
      entries.delete(folder)
      continue
    }
    const restored = await restoreTreePaths(
      git,
      root,
      folderTree(entries, folder),
      folderTree(baseEntries, folder),
      inner,
      listsEveryAddition
    )
    if (restored) {
      entries.set(folder, `040000 tree ${restored}`)
    } else {
      entries.delete(folder)
    }
  }
  if (entries.size === 0) {
    return null
  }
  return writeTree(git, root, [...entries].map(([name, entry]) => `${entry}\t${name}\0`).join(''))
}

/** Rebuilds the snapshot with `paths` as they are in `base`, so their edits never reach the child. */
export async function keepOutOfSnapshot(
  git: WorkingTreeCarryGit,
  targetPath: string,
  snapshot: string,
  base: string,
  paths: readonly string[],
  listsEveryAddition: boolean
): Promise<string> {
  const tree =
    (await restoreTreePaths(git, targetPath, snapshot, base, paths, listsEveryAddition)) ??
    (await git(['mktree'], targetPath, '')).trim()
  const parents = ['-p', base, '-p', `${snapshot}^2`]
  return (
    await git([...CARRY_IDENTITY, 'commit-tree', tree, ...parents, '-m', 'Orca'], targetPath)
  ).trim()
}
