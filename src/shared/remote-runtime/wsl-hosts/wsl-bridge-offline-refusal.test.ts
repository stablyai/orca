import { describe, expect, it } from 'vitest'
import {
  isWslDistroNotRunningRefusal,
  isWslDistroStoppedRefusal,
  wslBridgeOfflineMessage,
  wslBridgeOfflineRefusalDistro,
  wslNotRunningRefusalDistro
} from './wsl-distro-not-running-refusal'

// Over IPC only the text survives: pollers must read the offline refusal as "stopped" so they keep
// their rows and never retry into the distro.
describe('the offline-bridge refusal text', () => {
  const wrapped = `Error invoking remote method 'fs:readDir': WslBridgeOfflineError: ${wslBridgeOfflineMessage('Ubuntu')}`

  it('reads as a stopped refusal naming its distro', () => {
    expect(isWslDistroNotRunningRefusal(new Error(wrapped))).toBe(true)
    expect(isWslDistroStoppedRefusal(new Error(wrapped))).toBe(true)
    expect(wslNotRunningRefusalDistro(wrapped)).toBe('ubuntu')
    expect(wslBridgeOfflineRefusalDistro(wrapped)).toBe('Ubuntu')
  })

  it('is not confused with an ordinary stopped refusal', () => {
    expect(wslBridgeOfflineRefusalDistro("WSL distro 'Ubuntu' is not running. Retry.")).toBeNull()
  })
})
