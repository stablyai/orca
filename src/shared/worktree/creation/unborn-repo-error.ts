const UNBORN_REPO_ERROR_PATTERN =
  /^Repository(?:\s+"([^"]+)")?\s+has no commits yet\s+\(unborn branch "([^"]+)"\)\./i

const RAW_ORPHAN_TRACK_CONFLICT_PATTERN =
  /no possible source branch,\s*inferring\s+'--orphan'[\s\S]*options\s+'--orphan'\s+and\s+'--track'\s+cannot be used together/i

export type ParsedUnbornRepoCreateError = {
  repoName?: string
  branchName?: string
}

export function formatUnbornRepoCreateError(branchName: string, repoName?: string): string {
  const subject = repoName ? `Repository "${repoName}"` : 'Repository'
  return `${subject} has no commits yet (unborn branch "${branchName}"). Create an initial commit first, then try again.`
}

export function parseUnbornRepoCreateError(message: string): ParsedUnbornRepoCreateError | null {
  const structured = UNBORN_REPO_ERROR_PATTERN.exec(message.trim())
  if (structured) {
    return {
      ...(structured[1] ? { repoName: structured[1] } : {}),
      ...(structured[2] ? { branchName: structured[2] } : {})
    }
  }
  if (RAW_ORPHAN_TRACK_CONFLICT_PATTERN.test(message)) {
    return {}
  }
  return null
}

export function isUnbornRepoCreateError(message: string): boolean {
  return parseUnbornRepoCreateError(message) !== null
}
