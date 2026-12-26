// COMPAT(desktop-core-owner): internal startup switch; delete with the main-owned path at flip.
import type { DesktopCoreOwner } from './desktop-core-owner-switch'

export const DESKTOP_CORE_OWNER_GET_STATUS_CHANNEL = 'app:desktopCoreOwner:getStatus'
export const DESKTOP_CORE_OWNER_SET_ENABLED_CHANNEL = 'app:desktopCoreOwner:setEnabled'

export type DesktopCoreOwnerFailureReason = 'startup_crash_loop' | 'backend_unavailable'

export type DesktopCoreOwnerDisabledAfterFailure = {
  appVersion: string
  reason: DesktopCoreOwnerFailureReason
  at: number
}

export type DesktopCoreOwnerStatus = {
  appliedOwner: DesktopCoreOwner
  configuredEnabled: boolean
  envOverride: DesktopCoreOwner | null
  disabledAfterFailure: DesktopCoreOwnerDisabledAfterFailure | null
  restartRequired: boolean
}
