/** A repo-relative path naming one blob in a commit tree; tree edits must never escape it. */
export function validateStackCommitFilePath(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Missing file path.')
  }
  const segments = value.replace(/\\/g, '/').split('/')
  if (
    value.length === 0 ||
    value.includes('\0') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error('File path must be a relative path inside the repository.')
  }
  return value
}
