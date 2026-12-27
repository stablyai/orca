export type JjVersion = { major: number; minor: number; patch: number }

// Linked Git worktrees for jj workspaces and map literals in `json()` templates both arrived in 0.46;
// 0.48 is the oldest release this integration has been verified against.
export const MINIMUM_SUPPORTED_JJ_VERSION: JjVersion = { major: 0, minor: 48, patch: 0 }

/** Parses `jj --version` output such as `jj 0.48.0` or `jj 0.48.0-12-gabcdef`; the version must lead the output. */
export function parseJjVersion(output: string): JjVersion | null {
  const match = /^jj (\d+)\.(\d+)\.(\d+)(?:[-+\s]|$)/.exec(output)
  if (!match) {
    return null
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

export function compareJjVersions(left: JjVersion, right: JjVersion): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch
}

export function isSupportedJjVersion(version: JjVersion): boolean {
  return compareJjVersions(version, MINIMUM_SUPPORTED_JJ_VERSION) >= 0
}

export function formatJjVersion(version: JjVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`
}
