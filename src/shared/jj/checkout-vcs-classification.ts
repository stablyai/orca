import type { JjVersion } from './jj-version'

export type UnresolvedCheckoutVcsReason =
  /** `.jj` exists but the `jj` binary could not be found on the checkout's host. */
  | 'jj-missing'
  | 'jj-unsupported-version'
  /** jj cannot be run for this checkout's host yet (WSL). */
  | 'unsupported-host'
  /** `.jj` exists without a `.git` beside it. */
  | 'not-colocated'
  /** The jj repo has more than one operation head; resolving it would write to the operation log. */
  | 'operation-diverged'
  /** jj's current workspace here is not registered at this path. */
  | 'workspace-not-registered'
  /** `.git` and the jj repo point at different Git stores. */
  | 'git-store-mismatch'
  | 'probe-failed'

/**
 * How a checkout must be driven. `verified-jj` means jj's current workspace is registered at the
 * checkout and shares its Git store; it is not authority to remove or rewrite the checkout.
 * Anything not positively `native-git` or `verified-jj` is unresolved.
 */
export type CheckoutVcsClassification =
  | { kind: 'native-git' }
  | {
      kind: 'verified-jj'
      workspaceName: string
      /** False for workspaces added with `jj workspace add`. A hint from on-disk layout, not verified. */
      isPrimaryWorkspace: boolean
      jjVersion: JjVersion
    }
  | { kind: 'unresolved'; reason: UnresolvedCheckoutVcsReason; detail?: string }
