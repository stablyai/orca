// Editors on Windows often save a BOM, which JSON and config parsers otherwise report as an error.
// A charCode check, not a regex literal: bundlers emit that as a raw BOM, which the orcad bundle rejects.
export function withoutByteOrderMark(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
}

/** For hand-written JSON files: the BOM is the editor's, never the author's syntax error. */
export function parseJsonWithoutByteOrderMark(content: string): unknown {
  return JSON.parse(withoutByteOrderMark(content))
}

/** Windows editors also write UTF-16; UTF-32 is tried first because UTF-32LE shares the UTF-16LE prefix. */
export function decodeTextWithByteOrderMark(bytes: Uint8Array): string {
  const utf32le = bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00
  const utf32be = bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff
  if (utf32le || utf32be) {
    return new TextDecoder('utf-8').decode(bytes)
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes)
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes)
  }
  return new TextDecoder('utf-8').decode(bytes)
}
