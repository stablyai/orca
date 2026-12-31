export const ENDS_WITH_ESCAPE_RE = /(?<!\\)(?:\\\\)*\\$/

// `<<EOF`, `<<-'EOF'`, `<<\EOF` or `<<E'OF'`, but not `<<<`.
const HERE_DOCUMENT_START_RE =
  /<<(?<!<<<)(?!<)(-?)[ \t]*((?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s;&|<>()'"`\\])+)/y
const HERE_DOCUMENT_WORD_QUOTE_RE = /'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/g

export type HereDocument = { endWord: string; isQuoted: boolean; stripsTabs: boolean }

export function readHereDocumentStart(line: string, index: number): HereDocument[] {
  HERE_DOCUMENT_START_RE.lastIndex = index
  const start = HERE_DOCUMENT_START_RE.exec(line)
  if (!start) {
    return []
  }
  const endWord = start[2].replace(
    HERE_DOCUMENT_WORD_QUOTE_RE,
    (_, singleQuoted, doubleQuoted, escaped) =>
      singleQuoted ?? doubleQuoted?.replace(/\\([$`"\\])/g, '$1') ?? escaped
  )
  return [{ endWord, isQuoted: endWord !== start[2], stripsTabs: start[1] === '-' }]
}

/** The line below `after` that ends the here-document; undefined when none does. */
export function findHereDocumentEnd(
  lines: string[],
  after: number,
  { endWord, isQuoted, stripsTabs }: HereDocument
): number | undefined {
  const end = lines.findIndex(
    (text, at) =>
      at > after &&
      (stripsTabs ? text.replace(/^\t+/, '') : text) === endWord &&
      // Unquoted text goes on after a `\` at the end of a line.
      (isQuoted || at === after + 1 || !ENDS_WITH_ESCAPE_RE.test(lines[at - 1]))
  )
  return end === -1 ? undefined : end
}
