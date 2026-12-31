import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { BuiltInEditorId } from '../../editor/launch/open-in-applications'
import type { RuntimeFileOpenPosition } from '../../file-access/runtime-editor-file-open'

export type ShellOpenExternalEditorRequest = {
  path: string
  isDirectory?: boolean
  /** Id of a persisted Open In application; main launches its saved command. */
  openInApplicationId?: string
  builtInEditorId?: BuiltInEditorId
  /** Legacy callers only; main accepts it solely when it equals a saved or built-in command. */
  command?: string
  connectionId?: string | null
  /** Host that owns `path`; main refuses unless it is `local`, a WSL host (Windows), or, with `connectionId`, that SSH host or a server running on it. */
  ownerHostId: ExecutionHostId
}

export type ShellOpenPathFailureReason =
  | 'not-absolute'
  | 'not-found'
  | 'launch-failed'
  | 'remote-runtime-unsupported'
  | 'ssh-target-not-found'
  | 'ssh-target-invalid'
  | 'ssh-alias-required'
  | 'remote-editor-unsupported'

export type ShellOpenLocalPathFailureReason = Extract<
  ShellOpenPathFailureReason,
  'not-absolute' | 'not-found' | 'launch-failed' | 'remote-runtime-unsupported'
>

export type ShellOpenLocalPathResult =
  | { ok: true }
  | { ok: false; reason: ShellOpenLocalPathFailureReason }

export type ShellOpenExternalEditorResult =
  | { ok: true }
  | {
      ok: false
      reason: Exclude<ShellOpenPathFailureReason, 'ssh-alias-required'>
    }
  | { ok: false; reason: 'ssh-alias-required'; host: string; port: number }

/**
 * Outcome of opening a linked local file. `open-in-editor`: main did not hand the file to the OS
 * because it is a script or launcher that is readable text; the caller shows it in Orca instead.
 */
export type ShellOpenFileResult = 'opened' | 'revealed' | 'open-in-editor' | 'failed'

export type ShellOpenRemoteMappedLocalRequest = {
  hostId: ExecutionHostId
  remotePath: string
  mode: 'open' | 'reveal'
  /** When true, main requires the matched saved mapping to have `openLocallyByDefault` enabled. */
  requireDefaultEnabled?: boolean
  location?: RuntimeFileOpenPosition
  htmlHash?: string
}

export type ShellOpenRemoteMappedLocalResult =
  | { status: 'opened'; localPath: string }
  | { status: 'unconfirmed'; localPath: string }
  | { status: 'revealed'; localPath: string }
  | { status: 'not-found'; localPath: string }
  | { status: 'unc-host-not-allowed'; localPath: string; uncHost: string }
  | { status: 'outside-mapping'; localPath: string }
  | { status: 'unmapped' }
  | { status: 'failed'; localPath?: string }
