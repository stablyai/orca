const UNBORN_REPO_ERROR_PATTERN =
  /^Repository(?:\s+("(?:[^"\\]|\\.)+"))?\s+has no commits yet\s+\(unborn branch ("(?:[^"\\]|\\.)+")\)\./i

const RAW_ORPHAN_TRACK_CONFLICT_PATTERN =
  /no possible source branch,\s*inferring\s+'--orphan'[\s\S]*options\s+'--orphan'\s+and\s+'--track'\s+cannot be used together/i

export type ParsedUnbornRepoCreateError = {
  repoName?: string
  branchName?: string
}

function decodeQuotedValue(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'string' && parsed.length > 0 ? parsed : undefined
  } catch {
    return undefined
  }
}

export function formatUnbornRepoCreateError(branchName: string, repoName?: string): string {
  const subject = repoName ? `Repository ${JSON.stringify(repoName)}` : 'Repository'
  return `${subject} has no commits yet (unborn branch ${JSON.stringify(branchName)}). Create an initial commit first, then try again.`
}

export function parseUnbornRepoCreateError(message: string): ParsedUnbornRepoCreateError | null {
  const structured = UNBORN_REPO_ERROR_PATTERN.exec(message.trim())
  if (structured) {
    const repoName = structured[1] ? decodeQuotedValue(structured[1]) : undefined
    const branchName = structured[2] ? decodeQuotedValue(structured[2]) : undefined
    return {
      ...(repoName ? { repoName } : {}),
      ...(branchName ? { branchName } : {})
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
