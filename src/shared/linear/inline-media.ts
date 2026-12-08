import type { Image, ImageReference, Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export type LinearInlineMediaSource = 'description' | 'comment' | 'child-description'

export type LinearInlineMedia = {
  source: LinearInlineMediaSource
  sourceId?: string
  url: string
  altText?: string | null
  fileName?: string | null
  linearUpload: boolean
}

const markdownParser = unified().use(remarkParse)
const HTML_MEDIA_SRC_PATTERN = /<(?:img|video|audio|source)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi
const LINEAR_UPLOAD_HOST = 'uploads.linear.app'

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

  const definitions = new Map<string, string>()
  const images: (Image | ImageReference)[] = []
  const pending: Nodes[] = [markdownParser.parse(markdown)]
  while (pending.length > 0) {
    const node = pending.pop()!
    if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url)
    } else if (node.type === 'image' || node.type === 'imageReference') {
      images.push(node)
    }
    if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push(node.children[i])
      }
    }
  }
  for (const node of images) {
    const url = node.type === 'image' ? node.url : definitions.get(node.identifier)
    if (url) {
      addMedia(media, seen, url, source, sourceId, node.alt ?? null)
    }
  }
  for (const match of markdown.matchAll(HTML_MEDIA_SRC_PATTERN)) {
    addMedia(media, seen, match[1] ?? '', source, sourceId, null)
  }

  return media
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
