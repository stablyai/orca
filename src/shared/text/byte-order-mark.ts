// Editors on Windows often save a BOM, which JSON and config parsers otherwise report as an error.
// Char codes, not literals: bundlers emit those as a raw BOM, which the orcad bundle rejects.
export const BYTE_ORDER_MARK = String.fromCharCode(0xfeff)

export function hasByteOrderMark(content: string): boolean {
  return content.charCodeAt(0) === 0xfeff
}

export function withoutByteOrderMark(content: string): string {
  return hasByteOrderMark(content) ? content.slice(1) : content
}

/** Gives text held without a BOM the BOM of the file text it came from; empty text is an empty file. */
export function withByteOrderMarkOf(fileText: string, text: string): string {
  return text !== '' && hasByteOrderMark(fileText) ? BYTE_ORDER_MARK + text : text
}

/** For an editor that also edits the same text: the parser sees `text`, and the writer rejoins `bom`. */
export function splitByteOrderMark(content: string): { bom: string; text: string } {
  const text = withoutByteOrderMark(content)
  return { bom: content === text ? '' : BYTE_ORDER_MARK, text }
}

/** For hand-written JSON files: the BOM is the editor's, never the author's syntax error. */
export function parseJsonWithoutByteOrderMark(content: string): unknown {
  return JSON.parse(withoutByteOrderMark(content))
}

/** A UTF-16 BOM marks text that the NUL-byte binary heuristic would otherwise reject.
 *  UTF-32LE starts FF FE 00 00 and is not UTF-16; TextDecoder cannot read it either. */
export function hasUtf16ByteOrderMark(bytes: Uint8Array): boolean {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return !(bytes.length >= 4 && bytes[2] === 0 && bytes[3] === 0)
  }
  return bytes[0] === 0xfe && bytes[1] === 0xff
}

/** For text files and stdin: Windows PowerShell 5.1 writes UTF-16 with a BOM by default.
 *  A BOM overrides the fallback encoding (UTF-8 by default). Undefined for UTF-32, which TextDecoder
 *  cannot read and whose FF FE 00 00 signature would otherwise pass as UTF-16LE. */
export function decodeTextWithByteOrderMark(
  bytes: Uint8Array,
  options?: { fallbackEncoding?: string; fatal?: boolean }
): string | undefined {
  const utf32 =
    bytes.length >= 4 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) ||
      (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff))
  if (utf32) {
    return undefined
  }
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
          ? 'utf-8'
          : (options?.fallbackEncoding ?? 'utf-8')
  return new TextDecoder(encoding, { fatal: options?.fatal }).decode(bytes)
}
