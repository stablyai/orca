/**
 * The name a Rename box commits: what was typed, trimmed, or null when that is empty or the current
 * name. Each box starts with the current name, so an untouched one keeps that name's outer spaces.
 */
export function renamedFileName(typed: string, currentName: string): string | null {
  const name = typed.trim()
  return !name || typed === currentName || name === currentName ? null : name
}
