/** Worktree-relative folder that client files dropped onto a remote workspace are uploaded into. */
export const DROP_STAGING_RELATIVE_DIR = '.orca/drops'

/** Whether a POSIX or Windows path is an uploaded copy inside that folder. */
export function isDropStagingPath(path: string): boolean {
  return path.replaceAll('\\', '/').includes(`/${DROP_STAGING_RELATIVE_DIR}/`)
}

// Why: `*` also matches the ignore file itself. Un-ignoring it (`!.gitignore`) left
// `?? .orca/.gitignore` behind, which still blocked a plain workspace delete.
export const DROP_STAGING_GITIGNORE_CONTENT = '*\n'
