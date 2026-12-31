/** Git 2.25 is Orca's core-workflow baseline (docs/agents-md-refs/git-workflow.md). */
const MINIMUM_GIT_VERSION = { major: 2, minor: 25 } as const

export const MINIMUM_SUPPORTED_GIT_VERSION = `${MINIMUM_GIT_VERSION.major}.${MINIMUM_GIT_VERSION.minor}`

type GitVersion = {
  /** The complete version Git reported, without the `git version` prefix. */
  version: string
  major: number
  minor: number
}

const GIT_VERSION_RE = /(\d+)\.(\d+)((?:\.[0-9A-Za-z-]+)*)/

/** Reads a bare version or `git --version` output, such as "git version 2.23.0 (Apple Git-126)". */
export function parseGitVersion(versionText: string | undefined): GitVersion | null {
  const match = versionText ? GIT_VERSION_RE.exec(versionText) : null
  if (!match) {
    return null
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor)
    ? { version: `${match[1]}.${match[2]}${match[3]}`, major, minor }
    : null
}

export function isSupportedGitVersion(version: Pick<GitVersion, 'major' | 'minor'>): boolean {
  return (
    version.major > MINIMUM_GIT_VERSION.major ||
    (version.major === MINIMUM_GIT_VERSION.major && version.minor >= MINIMUM_GIT_VERSION.minor)
  )
}
