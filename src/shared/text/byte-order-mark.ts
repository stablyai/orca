// Editors on Windows often save a BOM, which JSON and config parsers otherwise report as an error.
// A charCode check, not a regex literal: bundlers emit that as a raw BOM, which the orcad bundle rejects.
export function withoutByteOrderMark(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}
