import { describe, expect, it } from 'vitest'
import {
  isWslDistroNotRunningRefusal,
  isWslDistroStoppedRefusal,
  wslBridgeOfflineMessage,
  wslBridgeOfflineRefusalDistro,
  wslNotRunningRefusalDistro
} from './wsl-distro-not-running-refusal'

// Over IPC only the text survives, so the refusal carries a stable code in it.
describe('the offline-bridge refusal', () => {
  const wrapped = `Error invoking remote method 'fs:readDir': WslBridgeOfflineError: ${wslBridgeOfflineMessage('Ubuntu')}`

  it('is matched by its code, and pollers keep their last data on it', () => {
    expect(wslBridgeOfflineRefusalDistro(new Error(wrapped))).toBe('Ubuntu')
    expect(isWslDistroNotRunningRefusal(new Error(wrapped))).toBe(true)
  })

  it('is not a not-running refusal: nothing waits for the distro or offers to start it', () => {
    expect(wslNotRunningRefusalDistro(wrapped)).toBeNull()
    expect(isWslDistroStoppedRefusal(wrapped)).toBe(false)
    expect(wslBridgeOfflineMessage('Ubuntu')).not.toMatch(/start it|not running/)
  })

  it('is not confused with an ordinary stopped refusal', () => {
    expect(wslBridgeOfflineRefusalDistro("WSL distro 'Ubuntu' is not running. Retry.")).toBeNull()
  })
})
