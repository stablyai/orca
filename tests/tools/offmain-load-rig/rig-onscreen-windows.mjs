// Lists on-screen windows (macOS) so a run can prove that no test window or keychain dialog appeared.
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const script = path.join(import.meta.dirname, 'list-onscreen-windows.jxa.js')

export function onScreenWindows() {
  if (process.platform !== 'darwin') {
    return []
  }
  return execFileSync('osascript', ['-l', 'JavaScript', script], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [pid, layer, owner, name] = line.split('\t')
      return { pid: Number(pid), layer: Number(layer), owner, name }
    })
}

/** Windows that were not on screen in the baseline, keyed by owner and title. */
export function newWindowsSince(baseline) {
  const seen = new Set(baseline.map((w) => `${w.owner}\t${w.name}`))
  return onScreenWindows().filter((w) => !seen.has(`${w.owner}\t${w.name}`))
}

const DIALOG_OWNERS =
  /^(?:SecurityAgent|coreautha|CoreServicesUIAgent|UserNotificationCenter|Electron|Keychain Access)$/

/** New windows that are a keychain/security dialog or belong to the rig's own processes. */
export function suspiciousWindows(fresh, rigPids) {
  return fresh.filter(
    (w) =>
      rigPids.includes(w.pid) ||
      DIALOG_OWNERS.test(w.owner) ||
      /keychain/i.test(`${w.owner} ${w.name}`)
  )
}
