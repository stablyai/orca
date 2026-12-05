import { iterateNulDelimitedFields } from '../commands/nul-delimited-fields'
import { GitCommitIdentityError } from './git-commit-identity-error'

export type GitCommitIdentityField = 'name' | 'email'

export type RepoCommitIdentityValues = Record<GitCommitIdentityField, string | null>

export type RepoCommitIdentity = {
  local: RepoCommitIdentityValues
  effective: RepoCommitIdentityValues
}

export type SetRepoCommitIdentityResult =
  | { status: 'saved'; identity: RepoCommitIdentity }
  | { status: 'conflict' }

export type GitCommitIdentityRunner = (args: string[]) => Promise<{ stdout: string }>
export type GitCommitIdentityInput = { name: string; email: string } | null

export function isGitConfigNoMatch(error: unknown, code: number): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false
  }
  const stderr = 'stderr' in error ? error.stderr : undefined
  return error.code === code && (stderr === undefined || stderr === '')
}

export function commitIdentityPairMatches(
  left: RepoCommitIdentityValues,
  right: RepoCommitIdentityValues
): boolean {
  return left.name === right.name && left.email === right.email
}

function parseConfigValues(stdout: string): RepoCommitIdentityValues {
  const values: RepoCommitIdentityValues = { name: null, email: null }
  for (const record of iterateNulDelimitedFields(stdout)) {
    const separator = record.indexOf('\n')
    const key = separator === -1 ? record : record.slice(0, separator)
    if (key === 'user.name' || key === 'user.email') {
      if (separator === -1) {
        throw new GitCommitIdentityError(
          'git_commit_identity_config_value_missing',
          `${key} has no value in Git config.`,
          { key }
        )
      }
      values[key === 'user.name' ? 'name' : 'email'] = record.slice(separator + 1)
    }
  }
  return values
}

async function readConfigValues(
  runGit: GitCommitIdentityRunner,
  scope: 'local' | 'effective' | 'file',
  filePath?: string
): Promise<RepoCommitIdentityValues> {
  try {
    const { stdout } = await runGit([
      'config',
      ...(scope === 'local' ? ['--local', '--no-includes'] : []),
      ...(scope === 'file' ? ['--file', filePath!, '--no-includes'] : []),
      '--null',
      '--get-regexp',
      '^user\\.(name|email)$'
    ])
    return parseConfigValues(stdout)
  } catch (error) {
    if (isGitConfigNoMatch(error, 1)) {
      return { name: null, email: null }
    }
    throw error
  }
}

export function readGitCommitIdentityFile(
  runGit: GitCommitIdentityRunner,
  filePath: string
): Promise<RepoCommitIdentityValues> {
  return readConfigValues(runGit, 'file', filePath)
}

export async function readGitCommitIdentity(
  runGit: GitCommitIdentityRunner
): Promise<RepoCommitIdentity> {
  const [local, effective] = await Promise.all([
    readConfigValues(runGit, 'local'),
    readConfigValues(runGit, 'effective')
  ])
  return { local, effective }
}

function hasInvalidIdentityCharacter(value: string): boolean {
  return Array.from(value).some(
    (character) =>
      character.codePointAt(0)! < 32 ||
      character === '\u007f' ||
      character === '<' ||
      character === '>'
  )
}

export function validateGitCommitIdentity(identity: GitCommitIdentityInput): void {
  if (identity === null) {
    return
  }
  if (
    !identity.name.trim() ||
    hasInvalidIdentityCharacter(identity.name) ||
    !/^[^\s@<>]+@[^\s@<>]+$/u.test(identity.email) ||
    hasInvalidIdentityCharacter(identity.email)
  ) {
    throw new GitCommitIdentityError(
      'git_commit_identity_invalid_input',
      'Enter a Git name and a valid email address without control characters.'
    )
  }
}
