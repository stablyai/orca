// Quoted or escaped text, a separator, or a run of anything else; a quote with no partner matches alone.
const COMMAND_LIST_PIECE = /\\.|'[^']*'|"(?:[^"\\`]|[\\`].)*"|`[^`]*`|&&|\|\||[^\\'"`&|;(){}]+|[^]/g
const COMPOUND_COMMAND_END = /[;&]\s*(?:done|fi|esac)\b/

/** The line split at each ;, && and || outside quotes and groups; whole when either is unbalanced. */
export function splitCommandLists(line: string): string[] {
  if (COMPOUND_COMMAND_END.test(line)) {
    return [line]
  }
  const lists: string[] = []
  let start = 0
  let depth = 0
  for (const { 0: piece, index } of line.matchAll(COMMAND_LIST_PIECE)) {
    if (piece === '(' || piece === '{') {
      depth++
    } else if (piece === ')' || piece === '}') {
      depth--
    } else if (depth === 0 && (piece === ';' || piece === '&&' || piece === '||')) {
      lists.push(line.slice(start, index))
      start = index + piece.length
    }
    if (depth < 0 || piece === "'" || piece === '"' || piece === '`') {
      return [line]
    }
  }
  return depth === 0 ? [...lists, line.slice(start)] : [line]
}
