import { normalizeRelativePath } from './cross-platform-path'

export function normalizeWorktreeIncludeRelativePath(rawPath: string): string | null {
  const normalized = normalizeRelativePath(rawPath.replace(/\\/g, '/')).replace(/\/+$/, '')
  if (!normalized) {
    return null
  }
  const segments: string[] = []
  for (const segment of normalized.split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..' || segment.toLowerCase() === '.git') {
      return null
    }
    segments.push(segment)
  }
  return segments.length > 0 ? segments.join('/') : null
}
