// Terminal selections already expand tabs and normalize NBSP. Only plain spaces form a gutter.
const LEADING_SPACES = /^ */

export function stripTerminalSelectionGutter(selection: string): string {
  const lines = selection.split('\n')
  let gutter = Number.POSITIVE_INFINITY
  for (const line of lines) {
    // Exclude the Windows line ending when deciding whether a row is blank.
    const text = line.endsWith('\r') ? line.slice(0, -1) : line
    const indent = LEADING_SPACES.exec(text)?.[0].length ?? 0
    if (indent < text.length) {
      gutter = Math.min(gutter, indent)
    }
  }
  if (!Number.isFinite(gutter) || gutter === 0) {
    return selection
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    lines[i] = line.endsWith('\r') ? `${line.slice(gutter, -1)}\r` : line.slice(gutter)
  }
  return lines.join('\n')
}
