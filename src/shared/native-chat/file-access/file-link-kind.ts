import { fileLinkFragmentIndex, parseFileLinkLocation } from '../../file-links/file-link-location'

export type NativeChatFileLinkKind = 'html' | 'pdf' | 'file'

type NativeChatFileLinkPathKind = 'href' | 'resolved' | 'literal'

function stripHrefSuffix(path: string): string {
  const fragmentIndex = fileLinkFragmentIndex(path)
  const withoutFragment = fragmentIndex === -1 ? path : path.slice(0, fragmentIndex)
  const lastSlash = Math.max(withoutFragment.lastIndexOf('/'), withoutFragment.lastIndexOf('\\'))
  const queryIndex = withoutFragment.indexOf('?', lastSlash + 1)
  if (queryIndex === -1) {
    return withoutFragment
  }
  const beforeQuery = withoutFragment.slice(0, queryIndex)
  const filenameBeforeQuery = beforeQuery.slice(lastSlash + 1)
  const nameBeforeQuery =
    parseFileLinkLocation(filenameBeforeQuery)?.pathText ?? filenameBeforeQuery
  return /\.[A-Za-z]\w*$/.test(nameBeforeQuery) ? beforeQuery : withoutFragment
}

function cleanPath(path: string, pathKind: NativeChatFileLinkPathKind): string {
  if (pathKind === 'literal') {
    return path
  }
  const withoutSuffix = pathKind === 'resolved' ? path : stripHrefSuffix(path)
  return parseFileLinkLocation(withoutSuffix)?.pathText ?? withoutSuffix
}

/** Classify a file path for inline chat/item link icons and deliverable promotion. */
export function nativeChatFileLinkKind(
  path: string,
  options?: { pathKind?: NativeChatFileLinkPathKind }
): NativeChatFileLinkKind {
  const cleaned = cleanPath(path, options?.pathKind ?? 'href').trim()
  if (/\.html?$/i.test(cleaned)) {
    return 'html'
  }
  if (/\.pdf$/i.test(cleaned)) {
    return 'pdf'
  }
  return 'file'
}

export function nativeChatFileLinkBadge(kind: NativeChatFileLinkKind): 'HTML' | 'PDF' | null {
  switch (kind) {
    case 'html':
      return 'HTML'
    case 'pdf':
      return 'PDF'
    case 'file':
      return null
  }
}

/** Deliverable prominence order: HTML pages first, printable PDFs next, then other files. */
export function nativeChatFileDeliverableRank(kind: NativeChatFileLinkKind): number {
  switch (kind) {
    case 'html':
      return 0
    case 'pdf':
      return 1
    case 'file':
      return 2
  }
}
