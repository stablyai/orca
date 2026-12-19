import { SVG_PROLOG } from '../../file-content/image-file-signature'
import { withoutByteOrderMark } from '../../text/byte-order-mark'

// A second guard: repo icons render only through <img>, where SVG scripts never run.
const UNSAFE_SVG_PATTERNS = [
  /<(?:[\w.-]+:)?script/i,
  /<(?:[\w.-]+:)?foreignObject/i,
  /[\s"'/]on[a-z][\w.-]*\s*=/i,
  // URL parsers drop tabs and newlines inside a scheme.
  /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i
]

export function isSafeRepoIconSvgMarkup(markup: string): boolean {
  const text = withoutByteOrderMark(markup)
  const root = SVG_PROLOG.exec(text)?.[0].length ?? 0
  return (
    /^<svg[\s/>]/.test(text.slice(root, root + 5)) &&
    !UNSAFE_SVG_PATTERNS.some((pattern) => pattern.test(text))
  )
}
