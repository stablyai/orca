const LOCAL_HEADS = 'refs/heads/'

/** Porcelain branch field. A branch named `refs/custom/head` arrives as `refs/heads/refs/custom/head`. */
export function localBranchName(branch: string): string {
  if (branch.startsWith('refs/') && !branch.startsWith(LOCAL_HEADS)) {
    return ''
  }
  return branch.startsWith(LOCAL_HEADS) ? branch.slice(LOCAL_HEADS.length) : branch
}
