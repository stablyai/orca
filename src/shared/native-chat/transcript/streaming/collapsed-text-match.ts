// Bounded whitespace-collapsed prefix/containment matching with a linear KMP fallback.

export const WHITESPACE_COLLAPSE_NEEDED = /[^\S ]| {2}/
const CONTAINMENT_PREFIX_CHARS = 64

// Match ECMAScript \s so streaming comparisons agree with replace(/\s+/g, ' ').
function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0xa0 &&
      (code === 0xa0 ||
        code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x2028 ||
        code === 0x2029 ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x3000 ||
        code === 0xfeff))
  )
}

export function collapseWhitespace(value: string): string {
  return WHITESPACE_COLLAPSE_NEEDED.test(value) ? value.replace(/\s+/g, ' ').trim() : value
}

// Collapse only a bounded leading prefix so non-matching streaming previews never scan the full text.
function collapsedPrefix(value: string, maxChars: number): { prefix: string; complete: boolean } {
  const parts: string[] = []
  let collapsedLen = 0
  let index = 0
  const len = value.length
  while (index < len && collapsedLen < maxChars) {
    const code = value.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      parts.push(' ')
      collapsedLen += 1
      index += 1
      while (index < len && isWhitespaceCode(value.charCodeAt(index))) {
        index += 1
      }
      continue
    }
    const runStart = index
    const maxRunEnd = Math.min(len, runStart + (maxChars - collapsedLen))
    index += 1
    while (index < maxRunEnd && !isWhitespaceCode(value.charCodeAt(index))) {
      index += 1
    }
    parts.push(value.slice(runStart, index))
    collapsedLen += index - runStart
  }
  return {
    prefix: parts.length === 1 ? (parts[0] ?? '') : parts.join(''),
    complete: index === len
  }
}

// Match collapsed `preview` against `collapsedTarget` from `targetOffset` without allocating.
// `contain` requires exhausting `preview`; `extend` requires exhausting `collapsedTarget`.
export function matchCollapsedAt(
  preview: string,
  collapsedTarget: string,
  targetOffset: number,
  mode: 'contain' | 'extend'
): boolean {
  let targetIndex = targetOffset
  let previewIndex = 0
  const targetLen = collapsedTarget.length
  const previewLen = preview.length
  let inWhitespace = false
  while (targetIndex < targetLen && previewIndex < previewLen) {
    const code = preview.charCodeAt(previewIndex)
    if (isWhitespaceCode(code)) {
      if (!inWhitespace) {
        if (collapsedTarget.charCodeAt(targetIndex) !== 0x20) {
          return false
        }
        targetIndex += 1
        inWhitespace = true
      }
      previewIndex += 1
      continue
    }
    inWhitespace = false
    if (code !== collapsedTarget.charCodeAt(targetIndex)) {
      return false
    }
    targetIndex += 1
    previewIndex += 1
  }
  return mode === 'contain' ? previewIndex === previewLen : targetIndex === targetLen
}

// Guaranteed O(n + m) fallback search so diverged repeated-line prefixes stay linear.
function kmpIncludes(haystack: string, needle: string, startOffset: number): boolean {
  const m = needle.length
  const n = haystack.length
  if (m === 0) {
    return startOffset <= n
  }
  if (startOffset + m > n) {
    return false
  }
  const lps = new Int32Array(m)
  for (let i = 1, len = 0; i < m;) {
    if (needle.charCodeAt(i) === needle.charCodeAt(len)) {
      len += 1
      lps[i] = len
      i += 1
    } else if (len > 0) {
      len = lps[len - 1] ?? 0
    } else {
      i += 1
    }
  }
  for (let i = startOffset, j = 0; i < n;) {
    if (haystack.charCodeAt(i) === needle.charCodeAt(j)) {
      i += 1
      j += 1
      if (j === m) {
        return true
      }
    } else if (j > 0) {
      j = lps[j - 1] ?? 0
    } else {
      i += 1
    }
  }
  return false
}

export function collapsedIncludes(fullNormalized: string, preview: string): boolean {
  const { prefix, complete } = collapsedPrefix(preview, CONTAINMENT_PREFIX_CHARS)
  const matchIndex = fullNormalized.indexOf(prefix)
  if (complete || matchIndex === -1) {
    return matchIndex !== -1
  }
  if (matchCollapsedAt(preview, fullNormalized, matchIndex, 'contain')) {
    return true
  }
  return kmpIncludes(fullNormalized, collapseWhitespace(preview), matchIndex + 1)
}
