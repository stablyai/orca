import { isUtf8 } from 'node:buffer'

const HTML_FILENAME = /\.html?$/i
const MAX_BYTES = 20 * 1024 * 1024
// `$` ends an unclosed element, so a <style> inside a script, a comment or broken HTML is passed over.
const OPAQUE_HTML =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|pre|textarea)(?=[\s/>])[\s\S]*?(?:<\/\1(?=[\s/>])|$)/gi
const BREAK_BEFORE_DOT = /(?<![\\ \t\r\n])[ \t\r\n]+(?=\.)/g

export const isSlackHtmlUpload = (file: { name: string; size: number }): boolean =>
  HTML_FILENAME.test(file.name) && file.size <= MAX_BYTES

/** Slack guesses a file's type from its bytes and takes a CSS line like `.text` or `.v2 ` for
 *  assembler or troff, so the page shows as a binary. Inside <style>, line breaks before a "."
 *  become spaces: the same CSS at the same size. */
export function slackHtmlUploadBytes(name: string, bytes: Buffer): Buffer {
  if (!isSlackHtmlUpload({ name, size: bytes.length }) || !isUtf8(bytes)) {
    return bytes
  }
  // latin1 maps each byte to one character and back, so no other byte can change.
  const page = bytes.toString('latin1')
  const sent = page.replace(OPAQUE_HTML, (element, tag?: string) =>
    tag?.toLowerCase() === 'style' && /<\/style$/i.test(element)
      ? element.replace(BREAK_BEFORE_DOT, (space) => space.replace(/[\r\n]/g, ' '))
      : element
  )
  return sent === page ? bytes : Buffer.from(sent, 'latin1')
}
