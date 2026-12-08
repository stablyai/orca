import type { SshMutationExpectation } from '../remote-runtime/ssh/ssh-types'

export type RuntimeUploadSkipReason = 'missing' | 'symlink' | 'permission-denied' | 'unsupported'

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
    }
  | { sourcePath: string; status: 'skipped'; reason: RuntimeUploadSkipReason }
  | { sourcePath: string; status: 'failed'; reason: string }

export type StageRuntimeUploadResult = { sources: StagedRuntimeUploadSource[] }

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
  /** Progress key and cancel handle; every file of one dropped source shares it. */
  uploadId?: string
  /** Echoed on this file's progress events so a late one cannot count toward the next file. */
  fileSequence?: number
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
} & SshMutationExpectation

/** Bytes of one file that have reached the runtime, sent to the renderer that started the upload. */
export type RuntimeUploadProgressEvent = {
  uploadId: string
  sentBytes: number
  totalBytes: number
  fileSequence?: number
}
