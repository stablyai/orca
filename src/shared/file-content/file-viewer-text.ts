import { decodeStrictText } from './strict-text-decoder'
import { getDiskBaselineSignature } from '../file-write/disk-baseline-signature'

export type FileViewerText = {
  content: string
  isBinary: false
  readOnly?: true
  readOnlyEncoding?: 'gb18030'
  /** Disk checks read UTF-8, so the preview's baseline must be taken over that text, not the display text. */
  utf8DiskSignature?: string
}

// Short comments rarely give a reliable charset guess. Require two common GB2312
// ideographs at character boundaries, since even random byte pairs can be valid GBK.
function hasChineseText(bytes: Uint8Array): boolean {
  let common = 0
  for (let i = 0; i < bytes.length; i++) {
    const lead = bytes[i]
    if (lead <= 0x80) {
      continue
    }
    const trail = bytes[++i]
    if (trail >= 0x30 && trail <= 0x39) {
      i += 2
    } else if (lead >= 0xb0 && lead <= 0xd7 && trail >= 0xa1 && trail <= 0xfe) {
      common++
      if (common === 2) {
        return true
      }
    }
  }
  return false
}

export async function decodeFileViewerText(bytes: Uint8Array): Promise<FileViewerText> {
  try {
    // Keep the BOM and literal U+FFFD characters, just like a UTF-8 Buffer read.
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return { content, isBinary: false }
  } catch {
    const utf8 = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    if (!hasBom && hasChineseText(bytes)) {
      const content = await decodeStrictText(bytes, 'gb18030')
      // oxlint-disable-next-line eslint/no-control-regex -- Do not reinterpret binary controls as source.
      if (content && !/[\x01-\x08\x0b\x0e-\x1f\x7f-\x9f]/u.test(content)) {
        return {
          content,
          isBinary: false,
          readOnly: true,
          readOnlyEncoding: 'gb18030',
          utf8DiskSignature: getDiskBaselineSignature(utf8)
        }
      }
    }
    return { content: utf8, isBinary: false }
  }
}
