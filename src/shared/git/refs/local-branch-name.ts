const LOCAL_HEADS = 'refs/heads/'

/** Short name of a local branch. A symbolic HEAD outside refs/heads has none. An already-short name is unchanged. */
export function localBranchName(branch: string): string {
  if (branch.startsWith('refs/') && !branch.startsWith(LOCAL_HEADS)) {
    return ''
  }
  return branch.startsWith(LOCAL_HEADS) ? branch.slice(LOCAL_HEADS.length) : branch
}
