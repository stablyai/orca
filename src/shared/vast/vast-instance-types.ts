/** Where SSH reaches a Vast.ai instance: its machine's mapped port, or Vast's proxy when none is open. */
export type VastInstanceSshEndpoint = {
  host: string
  port: number
  route: 'direct' | 'proxy'
}

/** One rented instance, reduced to what the add-host picker shows; never holds a credential. */
export type VastInstanceSummary = {
  id: number
  label: string | null
  /** Vast's `actual_status`, such as `running`, `loading` or `stopped`; null while it has none. */
  status: string | null
  gpuName: string | null
  gpuCount: number | null
  dollarsPerHour: number | null
  /** Null until the instance is running with SSH reachable. */
  ssh: VastInstanceSshEndpoint | null
}

export type VastInstanceListFailure =
  | 'no-key'
  | 'key-rejected'
  | 'rate-limited'
  | 'unreachable'
  | 'unexpected-answer'

export type VastInstanceListResult =
  | { ok: true; instances: VastInstanceSummary[]; truncated: boolean }
  | { ok: false; reason: VastInstanceListFailure }

export type VastKeySaveResult = { ok: true } | { ok: false; reason: 'no-secure-storage' }

/** Vast.ai gives every SSH-capable instance a root login. */
export const VAST_SSH_USERNAME = 'root'
