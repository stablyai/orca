export type LinearInlineMediaSource = 'description' | 'comment' | 'child-description'

export type LinearInlineMedia = {
  source: LinearInlineMediaSource
  sourceId?: string
  url: string
  altText?: string | null
  fileName?: string | null
  linearUpload: boolean
}

const HTML_MEDIA_SRC_PATTERN = /<(?:img|video|audio|source)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi
const LINEAR_UPLOAD_HOST = 'uploads.linear.app'
const ESCAPED_PAREN_PATTERN = /\\([()])/g
// CommonMark caps balanced parentheses in a link/image destination at 32 levels.
const MAX_DESTINATION_PAREN_DEPTH = 32

export function extractLinearInlineMedia(
  markdown: string | null | undefined,
  source: LinearInlineMediaSource,
  sourceId?: string
): LinearInlineMedia[] {
  if (!markdown) {
    return []
  }
  const media: LinearInlineMedia[] = []
  const seen = new Set<string>()

  for (const image of extractMarkdownImages(markdown)) {
    addMedia(media, seen, image.url, source, sourceId, image.altText)
  }
  for (const match of markdown.matchAll(HTML_MEDIA_SRC_PATTERN)) {
    addMedia(media, seen, match[1] ?? '', source, sourceId, null)
  }

  return media
}

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
}

/** Scans CommonMark inline images `![alt](dest "title")`, supporting `<...>` and balanced/escaped parens. */
function extractMarkdownImages(markdown: string): { altText: string; url: string }[] {
  const results: { altText: string; url: string }[] = []
  let pos = 0
  while (pos < markdown.length) {
    const bang = markdown.indexOf('![', pos)
    if (bang === -1) {
      break
    }
    const altEnd = findAltEnd(markdown, bang + 2)
    if (altEnd === -1) {
      break
    }
    if (markdown[altEnd + 1] !== '(') {
      pos = bang + 2
      continue
    }
    if (!markdown.includes(')', altEnd + 2)) {
      break
    }
    const parsed = parseImageDestination(markdown, altEnd + 2)
    if (!parsed) {
      pos = bang + 2
      continue
    }
    results.push({ altText: markdown.slice(bang + 2, altEnd), url: parsed.url })
    pos = parsed.end
  }
  return results
}

function findAltEnd(markdown: string, start: number): number {
  for (let i = start; i < markdown.length; i += 1) {
    const ch = markdown[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === ']') {
      return i
    }
  }
  return -1
}

function parseImageDestination(
  markdown: string,
  start: number
): { url: string; end: number } | null {
  let i = start
  while (i < markdown.length && isSpace(markdown[i])) {
    i += 1
  }
  if (i >= markdown.length) {
    return null
  }

  let rawUrl = ''
  if (markdown[i] === '<') {
    const destStart = i + 1
    let closeAngle = -1
    for (let j = destStart; j < markdown.length; j += 1) {
      const ch = markdown[j]
      if (ch === '<' || ch === '\n' || ch === '\r') {
        return null
      }
      if (ch === '>') {
        closeAngle = j
        break
      }
    }
    if (closeAngle === -1) {
      return null
    }
    rawUrl = markdown.slice(destStart, closeAngle)
    i = closeAngle + 1
  } else {
    const destStart = i
    let parenDepth = 0
    while (i < markdown.length) {
      const ch = markdown[i]
      if (isSpace(ch)) {
        break
      }
      if (ch === '\\' && i + 1 < markdown.length) {
        i += 2
        continue
      }
      if (ch === '(') {
        parenDepth += 1
        if (parenDepth > MAX_DESTINATION_PAREN_DEPTH) {
          return null
        }
      } else if (ch === ')') {
        if (parenDepth === 0) {
          break
        }
        parenDepth -= 1
      }
      i += 1
    }
    if (parenDepth !== 0 || i === destStart) {
      return null
    }
    rawUrl = markdown.slice(destStart, i).replace(ESCAPED_PAREN_PATTERN, '$1')
  }

  const afterDest = i
  while (i < markdown.length && isSpace(markdown[i])) {
    i += 1
  }
  // Optional title separated from destination by whitespace.
  if (i > afterDest && (markdown[i] === '"' || markdown[i] === "'")) {
    const quote = markdown[i]
    i += 1
    while (i < markdown.length && markdown[i] !== quote) {
      i += markdown[i] === '\\' ? 2 : 1
    }
    if (markdown[i] !== quote) {
      return null
    }
    i += 1
    while (i < markdown.length && isSpace(markdown[i])) {
      i += 1
    }
  }
  if (markdown[i] !== ')') {
    return null
  }
  return { url: rawUrl, end: i + 1 }
}

function addMedia(
  media: LinearInlineMedia[],
  seen: Set<string>,
  rawUrl: string,
  source: LinearInlineMediaSource,
  sourceId: string | undefined,
  altText: string | null
): void {
  const url = rawUrl.trim()
  if (!isMediaUrl(url) || seen.has(url)) {
    return
  }
  seen.add(url)
  media.push({
    source,
    ...(sourceId ? { sourceId } : {}),
    url,
    altText: altText || null,
    fileName: fileNameFromUrl(url),
    linearUpload: isLinearUploadUrl(url)
  })
}

function isMediaUrl(url: string): boolean {
  if (!url) {
    return false
  }
  if (url.startsWith('data:image/') || url.startsWith('data:video/')) {
    return true
  }
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function isLinearUploadUrl(url: string): boolean {
  try {
    return new URL(url).hostname === LINEAR_UPLOAD_HOST
  } catch {
    return false
  }
}

function fileNameFromUrl(url: string): string | null {
  if (url.startsWith('data:')) {
    return null
  }
  try {
    const parsed = new URL(url)
    const last = parsed.pathname.split('/').findLast(Boolean)
    return last ? decodeURIComponent(last) : null
  } catch {
    return null
  }
}
