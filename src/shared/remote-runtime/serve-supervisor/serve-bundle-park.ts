import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ackFileName,
  acksDir,
  bundleCoordinationDir,
  bundleInfoPlistPath,
  decideServeParkHold,
  formatBundleIdentity,
  isProcessAlive,
  isServeSupervisorLabel,
  macAppBundleOf,
  macCoordinationRoot,
  parkRecordPath,
  parseServeParkRecord,
  supervisorsDir,
  SERVE_COORDINATION_PROTOCOL,
  type ServeParkRecord,
  type ServeSupervisorRegistration
} from './serve-bundle-coordination'
import { homedir } from 'node:os'

/** The supervisor's half of the desktop-install park protocol. */
export type ServeBundlePark = {
  heartbeat: (childPid: number | null) => void
  unregister: () => void
  /** A park the installer is asking for now, or null. */
  pendingPark: () => { attemptId: string } | null
  ack: (attemptId: string) => void
  /** True while the shared record says this bundle must stay stopped. */
  holds: () => boolean
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
  renameSync(temporary, path)
}

export function readJsonFileSync(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function resolveRealPathSync(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

export function resolveRealMacAppBundleSync(executable: string): string | null {
  const bundle = macAppBundleOf(executable)
  return bundle ? resolveRealPathSync(bundle) : null
}

export function readServeParkRecordSync(dir: string): ServeParkRecord | null {
  return parseServeParkRecord(readJsonFileSync(parkRecordPath(dir)))
}

export function readMacBundleIdentitySync(bundlePath: string): string {
  try {
    return formatBundleIdentity(statSync(bundleInfoPlistPath(bundlePath)))
  } catch {
    return formatBundleIdentity(null)
  }
}

/** Only installer-known launchd supervisors participate; unmanaged servers retain install refusal.
 * label supports owners that restart their own child, such as orcad. */
export function openServeBundlePark(input: {
  executable: string
  label?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  userDataRoot?: string
  now?: () => number
}): ServeBundlePark | null {
  const env = input.env ?? process.env
  const label = input.label ?? env.XPC_SERVICE_NAME
  if ((input.platform ?? process.platform) !== 'darwin' || !isServeSupervisorLabel(label)) {
    return null
  }
  const realBundle = resolveRealMacAppBundleSync(input.executable)
  if (!realBundle) {
    return null
  }
  const now = input.now ?? Date.now
  const dir = bundleCoordinationDir(
    realBundle,
    input.userDataRoot ?? macCoordinationRoot(homedir())
  )
  const registrationPath = join(supervisorsDir(dir), `${process.pid}.json`)
  return {
    heartbeat: (childPid) => {
      const registration: ServeSupervisorRegistration = {
        protocol: SERVE_COORDINATION_PROTOCOL,
        pid: process.pid,
        childPid,
        heartbeatAt: now(),
        label
      }
      try {
        writeJsonAtomic(registrationPath, registration)
      } catch {
        // Unregistered is safe: the installer then refuses, exactly as before this protocol.
      }
    },
    unregister: () => {
      try {
        rmSync(registrationPath, { force: true })
      } catch {
        // A leftover registration goes stale on its own heartbeat.
      }
    },
    pendingPark: () => {
      const record = readServeParkRecordSync(dir)
      return record?.phase === 'park' &&
        record.supervisorPids.includes(process.pid) &&
        decideServeParkHold(record, {
          now: now(),
          installerAlive: isProcessAlive(record.installerPid),
          bundleNow: record.bundleBefore
        }) === 'hold'
        ? { attemptId: record.attemptId }
        : null
    },
    ack: (attemptId) => {
      try {
        writeJsonAtomic(join(acksDir(dir), ackFileName(attemptId, process.pid)), {
          pid: process.pid,
          at: now()
        })
      } catch {
        // No ack means the installer gives up and the park ends; never a stuck service.
      }
    },
    holds: () => {
      const record = readServeParkRecordSync(dir)
      return (
        decideServeParkHold(record, {
          now: now(),
          installerAlive: record ? isProcessAlive(record.installerPid) : false,
          bundleNow: readMacBundleIdentitySync(realBundle)
        }) === 'hold'
      )
    }
  }
}
