// Literal directory names only. Keep the same policy for rg and live membership changes.
export function markdownDirectoryExclusions(value: string | undefined): string[] {
  const names = (value ?? '').split(',').map((name) => name.trim())
  return [
    ...new Set(
      names.filter((name) => /^[\w.-]{1,128}$/.test(name) && name !== '.' && name !== '..')
    )
  ].slice(0, 64)
}
