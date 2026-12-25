import { isRasterImagePreviewDimensions } from '../../file-preview/raster-image-preview-limits'

const SVG_PROLOG = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>)*/i
const SVG_SPACE = /[ \t\r\n]/
const SVG_ATTR_END = /[ \t\r\n=/>'"]/
const SVG_MAX_PERCENT = 1000
const SVG_LENGTH_RE = /^(\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(%|px|in|cm|mm|pt|pc|q)?$/i

const SVG_UNIT_TO_PX: Record<string, number> = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
  q: 96 / 101.6
}

type ParsedSvgLength = { kind: 'px'; value: number } | { kind: 'percent' } | { kind: 'invalid' }

function decodeXmlNumericCharRefs(raw: string): string | null {
  let invalid = false
  const decoded = raw.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex?: string, dec?: string) => {
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10)
    if (
      !Number.isSafeInteger(code) ||
      code <= 0 ||
      code > 0x10ffff ||
      (code >= 0xd800 && code <= 0xdfff)
    ) {
      invalid = true
      return ''
    }
    return String.fromCodePoint(code)
  })
  return invalid ? null : decoded
}

function parseSvgLength(raw: string): ParsedSvgLength {
  const decoded = decodeXmlNumericCharRefs(raw)
  if (decoded === null) {
    return { kind: 'invalid' }
  }
  const trimmed = decoded.trim()
  const match = SVG_LENGTH_RE.exec(trimmed)
  if (!match) {
    return { kind: 'invalid' }
  }
  const numeric = Number(match[1])
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { kind: 'invalid' }
  }
  const unit = (match[2] ?? '').toLowerCase()
  if (unit === '%') {
    return numeric <= SVG_MAX_PERCENT ? { kind: 'percent' } : { kind: 'invalid' }
  }
  const px = numeric * (SVG_UNIT_TO_PX[unit] ?? 1)
  return Number.isFinite(px) && px > 0 ? { kind: 'px', value: Math.ceil(px) } : { kind: 'invalid' }
}

function skipSvgSpace(text: string, index: number): number {
  let i = index
  while (i < text.length && SVG_SPACE.test(text[i]!)) {
    i += 1
  }
  return i
}

/** Scan `<svg ...>` open-tag attributes without matching name substrings or quoted values. */
function readSvgOpenTagDimensions(
  head: string,
  root: number
): { width: number | null; height: number | null } | null {
  let i = root + 4
  if (i >= head.length || !(SVG_SPACE.test(head[i]!) || head[i] === '/' || head[i] === '>')) {
    return null
  }
  let width: number | null = null
  let height: number | null = null
  while ((i = skipSvgSpace(head, i)) < head.length) {
    if (head[i] === '>') {
      return { width, height }
    }
    if (head[i] === '/') {
      return head[i + 1] === '>' ? { width, height } : null
    }
    const nameStart = i
    while (i < head.length && !SVG_ATTR_END.test(head[i]!)) {
      i += 1
    }
    if (i === nameStart) {
      return null
    }
    const name = head.slice(nameStart, i).toLowerCase()
    i = skipSvgSpace(head, i)
    if (head[i] !== '=') {
      if (name === 'width' || name === 'height') {
        return null
      }
      continue
    }
    i = skipSvgSpace(head, i + 1)
    if (i >= head.length) {
      return null
    }
    let rawValue: string
    const quote = head[i]!
    if (quote === '"' || quote === "'") {
      const end = head.indexOf(quote, i + 1)
      if (end === -1) {
        return null
      }
      rawValue = head.slice(i + 1, end)
      i = end + 1
    } else {
      const valStart = i
      while (i < head.length && !SVG_SPACE.test(head[i]!) && head[i] !== '>') {
        if (head[i] === '/' && head[i + 1] === '>') {
          break
        }
        i += 1
      }
      rawValue = head.slice(valStart, i)
    }
    if (name === 'width' || name === 'height') {
      const parsed = parseSvgLength(rawValue)
      if (parsed.kind === 'invalid') {
        return null
      }
      if (parsed.kind === 'px') {
        if (name === 'width') {
          width = width === null ? parsed.value : Math.max(width, parsed.value)
        } else {
          height = height === null ? parsed.value : Math.max(height, parsed.value)
        }
      }
    }
  }
  return null
}

/** Confirm an SVG payload starts with `<svg` and any explicit pixel width/height stays within preview limits. */
export function hasValidSvgRoot(svgText: string): boolean {
  const head = svgText.slice(0, 4096)
  const root = SVG_PROLOG.exec(head)?.[0].length ?? 0
  if (head.slice(root, root + 4) !== '<svg') {
    return false
  }
  const dims = readSvgOpenTagDimensions(head, root)
  if (!dims) {
    return false
  }
  const { width, height } = dims
  if (width !== null && !isRasterImagePreviewDimensions({ width, height: height ?? 1 })) {
    return false
  }
  if (height !== null && !isRasterImagePreviewDimensions({ width: width ?? 1, height })) {
    return false
  }
  return true
}
