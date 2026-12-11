export type AppLaunchAtLoginUnavailableReason = 'web-client' | 'unpackaged' | 'unsupported-platform'

export type AppLaunchAtLoginState = {
  supported: boolean
  canModify: boolean
  unavailableReason: AppLaunchAtLoginUnavailableReason | null
  openAtLogin: boolean
  startMinimized: boolean
}

export type AppLaunchAtLoginUpdate = {
  openAtLogin: boolean
  startMinimized: boolean
}
