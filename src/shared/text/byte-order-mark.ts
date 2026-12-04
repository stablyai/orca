// Editors on Windows often save a BOM, which JSON and config parsers otherwise report as an error.
// A charCode check, not a regex literal: bundlers emit that as a raw BOM, which the orcad bundle rejects.
export function withoutByteOrderMark(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

/** For hand-written JSON files: the BOM is the editor's, never the author's syntax error. */
export function parseJsonWithoutByteOrderMark(content: string): unknown {
  return JSON.parse(withoutByteOrderMark(content))
}
