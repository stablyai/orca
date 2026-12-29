export const EXACT_COMMIT_REF_FOR_EACH_FORMAT =
  '%(refname)%09%(objecttype)%09%(objectname)%09%(*objecttype)%09%(*objectname)'

/** Build a `git for-each-ref` pattern that matches only the exact ref without descending into child refs. */
export function exactForEachRefPattern(qualifiedRef: string): string {
  const lastCodePointMatch = /.$/su.exec(qualifiedRef)
  if (!lastCodePointMatch) {
    return qualifiedRef
  }
  const last = lastCodePointMatch[0]
  const prefix = qualifiedRef
    .slice(0, qualifiedRef.length - last.length)
    .replace(/[\\*?[]/g, '\\$&')
  if ((last.codePointAt(0) ?? 0) > 0x7f) {
    // Git's wildmatch treats bracket classes as single bytes; backslash-escape the final UTF-8 code point instead.
    return `${prefix}\\${last}`
  }
  const escapedLast =
    last === '\\' || last === ']' || last === '!' || last === '-' || last === '^'
      ? `\\${last}`
      : last
  return `${prefix}[${escapedLast}]`
}

export function buildExactCommitRefForEachArgs(qualifiedRef: string): string[] {
  return [
    'for-each-ref',
    '--count=1',
    `--format=${EXACT_COMMIT_REF_FOR_EACH_FORMAT}`,
    '--',
    exactForEachRefPattern(qualifiedRef)
  ]
}

export type ParsedExactRefLine =
  | { kind: 'commit'; oid: string }
  | { kind: 'nested_tag'; oid: string }

/** Parse one `git for-each-ref --count=1` line on exact refname match, surfacing nested tags for older Git peeling. */
export function parseExactRefLine(stdout: string, qualifiedRef: string): ParsedExactRefLine | null {
  const line = stdout.trim()
  if (!line) {
    return null
  }
  const [refname = '', objectType = '', objectName = '', peeledType = '', peeledName = ''] =
    line.split('\t')
  if (refname !== qualifiedRef) {
    return null
  }
  if (objectType === 'commit' && objectName) {
    return { kind: 'commit', oid: objectName }
  }
  if (objectType === 'tag' && peeledType === 'commit' && peeledName) {
    return { kind: 'commit', oid: peeledName }
  }
  if (objectType === 'tag' && peeledType === 'tag' && peeledName) {
    return { kind: 'nested_tag', oid: peeledName }
  }
  return null
}

/** Parse one `git for-each-ref --count=1` line and return its peeled commit OID only on exact refname match. */
export function parseExactCommitRefLine(stdout: string, qualifiedRef: string): string | null {
  const parsed = parseExactRefLine(stdout, qualifiedRef)
  return parsed?.kind === 'commit' ? parsed.oid : null
}

export type WorktreeBaseRefExists = (qualifiedRef: string) => Promise<boolean>

export async function resolveWorktreeAddBaseRef(
  baseRef: string,
  refExists: WorktreeBaseRefExists
): Promise<string> {
  if (baseRef.startsWith('refs/')) {
    return baseRef
  }

  // Qualify base-picker revisions so tags cannot shadow branches: prefer remote refs for slash-containing names, local refs otherwise.
  const candidates = baseRef.includes('/')
    ? [`refs/remotes/${baseRef}`, `refs/heads/${baseRef}`]
    : [`refs/heads/${baseRef}`]

  for (const candidate of candidates) {
    if (await refExists(candidate)) {
      return candidate
    }
  }

  return baseRef
}

/** Return the common branch name for qualified local/remote refs (refs/heads/main and refs/remotes/origin/main). Prepared-checkout retargets stay within that family to bound drift; bare names/commit IDs have none. */
export function worktreeBaseRefFamily(qualifiedRef: string): string | null {
  if (qualifiedRef.startsWith('refs/heads/')) {
    return qualifiedRef.slice('refs/heads/'.length) || null
  }
  if (qualifiedRef.startsWith('refs/remotes/')) {
    const withoutRemote = qualifiedRef.slice('refs/remotes/'.length)
    const separator = withoutRemote.indexOf('/')
    if (separator <= 0) {
      return null
    }
    const branch = withoutRemote.slice(separator + 1)
    // `refs/remotes/<remote>/HEAD` is a symbolic pointer, not a branch identity.
    return branch && branch !== 'HEAD' ? branch : null
  }
  return null
}
