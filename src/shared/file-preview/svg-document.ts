import { readStartTagAttributes } from '../text/html-start-tag-attributes'
import { htmlStartTagEnd } from '../text/html-start-tag-end'

export type SvgIntrinsicSize = { width: number; height: number }

// CSS absolute units in px; percentages and font-relative units have no size outside a page.
const ABSOLUTE_UNIT_PX: Record<string, number> = {
  '': 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6
}

export function isSvgFilePath(filePath: string): boolean {
  return /\.svg$/i.test(filePath)
}

/** Where a `<!...>` declaration's markup ends: after its `>` or the `[` opening a DOCTYPE's internal subset. */
function declarationEnd(markup: string, from: number): number {
  for (let index = from; index < markup.length; index += 1) {
    const char = markup[index]
    if (char === '"' || char === "'") {
      index = markup.indexOf(char, index + 1)
      if (index === -1) {
        return -1
      }
    } else if (char === '>' || char === '[') {
      return index + 1
    }
  }
  return -1
}

/** The root element's attributes when it is an SVG element, past comments, instructions and the DOCTYPE. */
function readSvgRootAttributes(markup: string): Map<string, string> | null {
  // Every skip only moves forward, so hostile or huge markup stays one linear pass.
  for (let index = markup.indexOf('<'); index !== -1; index = markup.indexOf('<', index)) {
    if (markup.startsWith('<!--', index)) {
      index = markup.indexOf('-->', index + 4)
    } else if (markup.startsWith('<?', index)) {
      index = markup.indexOf('?>', index + 2)
    } else if (markup[index + 1] === '!') {
      index = declarationEnd(markup, index + 2)
    } else {
      const svgName = /(?:[^\s/>:]+:)?svg(?=[\s/>])/iy
      svgName.lastIndex = index + 1
      if (!svgName.test(markup)) {
        return null
      }
      const end = htmlStartTagEnd(markup, svgName.lastIndex)
      return end === -1 ? null : readStartTagAttributes(markup.slice(svgName.lastIndex, end))
    }
    if (index === -1) {
      return null
    }
  }
  return null
}

function readLength(value: string | undefined): number | null {
  const match = value?.trim().match(/^([+]?\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z]*)$/i)
  const unit = match ? ABSOLUTE_UNIT_PX[match[2].toLowerCase()] : undefined
  const length = match && unit !== undefined ? Number(match[1]) * unit : Number.NaN
  return length > 0 ? length : null
}

function readViewBox(value: string | undefined): SvgIntrinsicSize | null {
  const [, , width, height] = (value ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  return width > 0 && height > 0 ? { width, height } : null
}

/**
 * The size an SVG draws at 100%: absolute `width`/`height`, a missing one derived from the
 * `viewBox` ratio, else the `viewBox` itself. Browsers report 300×150-style defaults instead.
 */
export function readSvgIntrinsicSize(markup: string): SvgIntrinsicSize | null {
  const attributes = readSvgRootAttributes(markup)
  if (!attributes) {
    return null
  }
  const width = readLength(attributes.get('width'))
  const height = readLength(attributes.get('height'))
  if (width !== null && height !== null) {
    return { width, height }
  }
  const viewBox = readViewBox(attributes.get('viewbox'))
  if (!viewBox) {
    return null
  }
  if (width !== null) {
    return { width, height: (width * viewBox.height) / viewBox.width }
  }
  if (height !== null) {
    return { width: (height * viewBox.width) / viewBox.height, height }
  }
  return viewBox
}

/** UTF-8 SVG markup from base64 bytes; null when they are not text, such as gzipped `.svgz` data. */
export function decodeSvgBase64(base64: string): string | null {
  try {
    const encoded = base64.replace(/\s/g, '')
    const bytes =
      'fromBase64' in Uint8Array && typeof Uint8Array.fromBase64 === 'function'
        ? Uint8Array.fromBase64(encoded)
        : Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

/** An `<img>` source for SVG markup; images never run the document's scripts or fetch its references. */
export function svgMarkupDataUri(markup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`
}
