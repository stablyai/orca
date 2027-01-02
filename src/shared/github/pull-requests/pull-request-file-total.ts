export const MAX_LISTED_PR_FILES = 300

/** A listing below the cap is complete and newer than the pull request's own count. */
export function pullRequestFileTotal(listed: number, changedFiles: number | undefined): number {
  return listed < MAX_LISTED_PR_FILES ? listed : Math.max(listed, changedFiles ?? 0)
}
