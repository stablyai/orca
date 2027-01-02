import type { ExecutionHostId } from '../../execution-host/execution-host'

export type WorkspacePortProbe = {
  id: string
  hostId?: ExecutionHostId
  instanceId?: string
  repoId: string
  displayName: string
  path: string
  /** Git checkout inside a Task Folder `path`; clients, older CLIs included, match `owner.path` against it. */
  checkoutPath?: string
}

type WorkspacePortAttributionConfidence = 'cwd' | 'command' | 'none'

export type WorkspacePortOwner = {
  worktreeId: string
  repoId: string
  displayName: string
  path: string
  confidence: WorkspacePortAttributionConfidence
}

type WorkspacePortBase = {
  id: string
  /** Address reported by the OS listener. May be a wildcard bind. */
  bindHost: string
  /** Address the renderer should copy/open. Wildcard binds are normalized to localhost. */
  connectHost: string
  port: number
  pid?: number
  socketId?: string
  processName?: string
  protocol: 'http' | 'https' | 'unknown'
}

export type WorkspacePort =
  | (WorkspacePortBase & {
      kind: 'workspace'
      owner: WorkspacePortOwner
      /** Prefer this origin for open/copy when a workspace PTY printed a URL matching the listener’s port. Excludes path, query, fragment and userinfo. */
      advertisedUrl?: string
      /** The workspace PTY that printed `advertisedUrl`, so the sidebar can open the terminal that runs this server. */
      advertisedPtyId?: string
    })
  | (WorkspacePortBase & {
      kind: 'container'
    })
  | (WorkspacePortBase & {
      kind: 'external'
    })

export type WorkspacePortScanRequest = {
  repoId?: string
  background?: boolean
  fresh?: boolean
}

export type WorkspacePortAdvertisedUrlChangedEvent =
  | { worktreeId: string; port: number }
  | { kind: 'first-local-pty' }

/** Asks whether a scanned listener serves a web page. Loopback only; the scan supplies host and port. */
export type WorkspacePortPageProbeRequest = {
  host: string
  port: number
  protocol: 'http' | 'https'
  expectedPid?: number
  expectedSocketId?: string
}

export type WorkspacePortPageProbeResult =
  | {
      kind: 'page'
      title: string | null
      faviconDataUrl: string | null
      metadataUnavailable?: true
      verifyListener?: true
    }
  | { kind: 'not-page' }

export type WorkspacePortKillRequest = {
  repoId?: string
  pid: number
  port: number
}

export type WorkspacePortKillResult =
  | { ok: true }
  | {
      ok: false
      /** English for older readers; `reasonCode` lets newer ones translate it. */
      reason: string
      reasonCode?: string
    }

export type WorkspacePortScanResult = {
  platform: NodeJS.Platform | 'unknown'
  scannedAt: number
  ports: WorkspacePort[]
  /** No workspace probes remain and listeners were not queried. Preserve only non-workspace rows. */
  skipped?: boolean
  unavailableReason?: string
  /** Client-side: the request failed, not the host's scan, so the host's next reply clears the failure. */
  requestFailed?: true
}

/** A scan of one execution host, named endpoint-relative (`local` or `ssh:<target>` as the host sees it). */
export type WorkspacePortHostScanResult = WorkspacePortScanResult & {
  executionHostId: string
}

export type WorkspacePortHostKillRequest = {
  worktree: string
  /** The host the row was scanned on; Stop is refused when the workspace now resolves elsewhere. */
  executionHostId: string
  pid: number
  port: number
}
