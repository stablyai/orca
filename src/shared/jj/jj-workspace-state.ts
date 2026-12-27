import type { UnresolvedCheckoutVcsReason } from './checkout-vcs-classification'
import type { JjWorkspaceSnapshot } from './jj-workspace-snapshot'

export type JjSnapshotRead =
  | {
      status: 'ok'
      snapshot: JjWorkspaceSnapshot
      /** What jj said while recording the files on disk, e.g. files it refused to snapshot. */
      refreshWarning?: string
    }
  | {
      status: 'error'
      reason: 'operation-diverged' | 'read-failed'
      /** Diagnostic text from jj; not a stable identifier. */
      message: string
    }

/**
 * What a client needs to present a checkout that may be a jj workspace.
 *
 * `jj` means the host verified jj manages the checkout, whether or not `read` succeeded; a failed
 * read does not make it a Git checkout again. `not-jj` and `unverified` both mean Git behaves as
 * usual there.
 */
export type JjWorkspaceState =
  | { kind: 'not-jj' }
  | { kind: 'unverified'; reason: UnresolvedCheckoutVcsReason }
  | { kind: 'jj'; workspaceName: string; read: JjSnapshotRead }

/**
 * What an explicit Refresh returns. `writes-disabled` means this host has not turned on
 * `experimentalJujutsu`, so it refused to write to the jj repo; that is not the same as a host too
 * old to know the method, which fails as an unknown method.
 */
export type JjRefreshResult =
  | JjWorkspaceState
  | { kind: 'writes-disabled' }
  /** Orca no longer has the workspace the caller selected; nothing was written. Safe to ask again. */
  | { kind: 'target-changed' }
