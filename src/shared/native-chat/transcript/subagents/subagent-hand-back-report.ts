/** The report inside a subagent's hand-back: Claude writes a column-zero `[Subagent hand-back]` line, then indents every report line two spaces. */
export function subagentHandBackReport(output: string): string {
  const lines = output.split('\n')
  const frame = lines.findLastIndex((line) => line.startsWith('[Subagent hand-back]'))
  return frame === -1
    ? output.trim()
    : lines
        .slice(frame + 1)
        .map((line) => line.replace(/^ {2}/, ''))
        .join('\n')
        .trim()
}
