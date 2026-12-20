import type { GitHistoryExecutor, GitHistoryItemRef, GitHistoryRefs } from './git-history-types'
import { gitHistoryRefFromFullName } from './git-history-log-parser'

export function isGitHistoryRefName(name: string): boolean {
  if (!/^refs\/(heads|remotes|tags)\/[^\s~^:?*[\\]+$/.test(name)) {
    return false
  }
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code <= 32 || code === 127) {
      return false
    }
  }
  return true
}

export function validateHistoryRefs(refs: GitHistoryRefs): void {
  if (
    Array.isArray(refs) &&
    (refs.length > 1000 || refs.some((name) => !isGitHistoryRefName(name)))
  ) {
    throw new Error('Expected full branch or tag ref names')
  }
}

export async function loadGitHistoryRefs(
  git: GitHistoryExecutor,
  cwd: string,
  query?: string
): Promise<GitHistoryItemRef[]> {
  const { stdout } = await git(
    [
      'for-each-ref',
      '--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00%(refname)%00%(worktreepath)%00',
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ],
    cwd
  )
  const search = query?.toLowerCase()
  // Only NUL followed by LF ends a row. Worktree paths can contain LF.
  const rows: string[][] = []
  const nested = new Set<string>()
  for (let start = 0; start < stdout.length;) {
    const end = stdout.indexOf('\0\n', start)
    const row = stdout.slice(start, end === -1 ? stdout.length : end).split('\0')
    start = end === -1 ? stdout.length : end + 2
    if (row[4] || !row[5] || (search && !row[5].toLowerCase().includes(search))) {
      continue
    }
    rows.push(row)
    if (row[3] === 'tag') {
      nested.add(row[0]!)
    }
  }
  const peeled = new Map<string, string>()
  if (nested.size) {
    const objects = [...nested]
    const result = await git(
      ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
      cwd,
      objects.map((oid) => `${oid}^{commit}\n`).join('')
    )
    result.stdout
      .trimEnd()
      .split('\n')
      .forEach((line, index) => {
        const [oid, type] = line.split(' ')
        const object = objects[index]
        if (object && oid && type === 'commit') {
          peeled.set(object, oid)
        }
      })
  }
  const refs: GitHistoryItemRef[] = []
  for (const [oid, type, peeledOid, peeledType, symref, name, worktreePath] of rows) {
    if (!name || symref) {
      continue
    }
    const revision =
      type === 'commit' ? oid : peeledType === 'commit' ? peeledOid : peeled.get(oid!)
    if (!revision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) {
      continue
    }
    refs.push({
      ...gitHistoryRefFromFullName(name, name, revision),
      ...(worktreePath ? { worktreePath } : {})
    })
  }
  return refs
}
