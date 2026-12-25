import { isRasterImagePreviewDimensions } from '../../file-preview/raster-image-preview-limits'

const SVG_PROLOG = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>)*/i
const SVG_SPACE = /[ \t\r\n]/
const SVG_ATTR_END = /[ \t\r\n=/>'"]/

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

function parseSvgPixelLength(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(px|in|cm|mm|pt|pc|q)?\s*$/i.exec(value)
  if (!match) {
    return null
  }
  const parsed = Number(match[1]) * (SVG_UNIT_TO_PX[(match[2] ?? '').toLowerCase()] ?? 1)
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : null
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
    const parsed = name === 'width' || name === 'height' ? parseSvgPixelLength(rawValue) : null
    if (parsed !== null) {
      if (name === 'width') {
        width = width === null ? parsed : Math.max(width, parsed)
      } else {
        height = height === null ? parsed : Math.max(height, parsed)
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
