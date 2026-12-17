export type BunAotRuntimeInstallState =
  | 'not-installed'
  | 'downloading'
  | 'stalled'
  | 'verifying'
  | 'ready'
  | 'error'
  | 'unsupported'

export type BunAotRuntimeStatus = {
  state: BunAotRuntimeInstallState
  /** True when the current Orca session is actively dispatching helpers through the AOT runtime. */
  activeInSession: boolean
  supported: boolean
  downloadedBytes: number
  totalBytes: number | null
  error: string | null
  binaryPath: string | null
  stalledSeconds: number
}

export const BUN_AOT_RUNTIME_PROGRESS_CHANNEL = 'bun-aot-runtime:progress'
export const BUN_AOT_RUNTIME_ACTIVE_ARGUMENT = '--orca-bun-aot-runtime-active'

export function isSameBunAotRuntimeStatus(a: BunAotRuntimeStatus, b: BunAotRuntimeStatus): boolean {
  return (
    a.state === b.state &&
    a.activeInSession === b.activeInSession &&
    a.supported === b.supported &&
    a.downloadedBytes === b.downloadedBytes &&
    a.totalBytes === b.totalBytes &&
    a.error === b.error &&
    a.binaryPath === b.binaryPath &&
    a.stalledSeconds === b.stalledSeconds
  )
}
