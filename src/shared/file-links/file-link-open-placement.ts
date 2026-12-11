export const DEFAULT_FILE_LINK_OPEN_PLACEMENT = 'split' as const

export type FileLinkOpenPlacement = 'split' | 'current-group'

export function normalizeFileLinkOpenPlacement(value: unknown): FileLinkOpenPlacement {
  return value === 'current-group' ? 'current-group' : DEFAULT_FILE_LINK_OPEN_PLACEMENT
}
