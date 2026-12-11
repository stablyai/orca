export type AppLaunchAtLoginUnavailableReason = 'web-client' | 'unpackaged' | 'unsupported-platform'

export type AppLaunchAtLoginNotice =
  | 'requires-approval'
  | 'managed-by-system'
  | 'conflicting-entries'

export type AppLaunchAtLoginState = {
  supported: boolean
  canModify: boolean
  unavailableReason: AppLaunchAtLoginUnavailableReason | null
  openAtLogin: boolean
  startMinimized: boolean
  notice?: AppLaunchAtLoginNotice
}

export type AppLaunchAtLoginUpdate = {
  openAtLogin: boolean
  startMinimized: boolean
}
