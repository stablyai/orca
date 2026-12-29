export type KeepOpenSource = 'default' | 'explicit' | 'user' | 'unknown'

export type WorkerRetention = {
  keepOpenSource?: KeepOpenSource
  manualRelease?: string[]
}
