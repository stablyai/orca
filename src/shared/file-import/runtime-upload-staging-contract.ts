import type { SshMutationExpectation } from '../remote-runtime/ssh/ssh-types'

type RuntimeUploadSkipReason = 'missing' | 'symlink' | 'permission-denied' | 'unsupported'

/** Fence source swaps between staging and upload; size alone misses same-size replacements. */
export type StagedRuntimeUploadFileIdentity = {
  byteLength: number
  /** 0 when the filesystem does not report one; compared only when both sides have it. */
  inode: number
  deviceId: number
  modifiedAtMs: number
}

export type StagedRuntimeUploadEntry =
  | { relativePath: string; kind: 'directory' }
  // Recheck staged identity against the file handle actually streamed at upload time.
  | ({ relativePath: string; kind: 'file' } & StagedRuntimeUploadFileIdentity)

export type StagedRuntimeUploadSource =
  | {
      sourcePath: string
      status: 'staged'
      name: string
      kind: 'file' | 'directory'
      entries: StagedRuntimeUploadEntry[]
      /** Nested symlinks skipped while walking a staged directory. */
      skippedSymlinkCount?: number
    }
  | {
      sourcePath: string
      status: 'skipped'
      reason: RuntimeUploadSkipReason
      /** Set when a directory source was skipped because it had no uploadable files. */
      kind?: 'directory'
    }
  | { sourcePath: string; status: 'failed'; reason: string }

/** Renderer → main request to pump one staged file's bytes to the runtime. */
export type RuntimeUploadFileStreamRequest = {
  environmentId: string
  /** Client-local path of the dropped source (file, or root of a dropped directory). */
  sourceRootPath: string
  /** Path of this file within the dropped directory; empty when the source is a file. */
  entryRelativePath: string
  /** Identity staging recorded; a source that no longer matches is refused, not streamed. */
  expected: StagedRuntimeUploadFileIdentity
  worktree: string
  /** Destination path on the runtime, relative to the worktree. */
  relativePath: string
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
} & SshMutationExpectation
