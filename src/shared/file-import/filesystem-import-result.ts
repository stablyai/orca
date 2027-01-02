export type ImportSkipReason = 'missing' | 'symlink' | 'permission-denied' | 'unsupported'

export type ResolveDroppedPathsResult = {
  resolvedPaths: string[]
  skipped: { sourcePath: string; reason: ImportSkipReason }[]
  failed: { sourcePath: string; reason: string }[]
}

export type ImportItemResult =
  | {
      sourcePath: string
      status: 'imported'
      destPath: string
      kind: 'file' | 'directory'
      renamed: boolean
      /** Nested symlinks skipped while uploading a directory with `skipNestedSymlinks`. */
      skippedSymlinkCount?: number
    }
  | {
      sourcePath: string
      status: 'skipped'
      reason: ImportSkipReason
      /** Set when a directory source was skipped because it had no uploadable files. */
      kind?: 'directory'
    }
  | {
      sourcePath: string
      status: 'failed'
      reason: string
    }
