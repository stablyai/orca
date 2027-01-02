/** Keep bundle-keyed coordination outside the macOS app being replaced so desktop installs can park supervised serve processes. */
import { createHash } from 'node:crypto'
import { dirname, join, win32 } from 'node:path'
import { isPositiveSafeInteger } from '../../validation/positive-safe-integer'

/** launchd label prefix `orca serve service install` writes; only those supervisors register. */
export const SERVE_LAUNCHD_LABEL_PREFIX = 'com.stablyai.orca.serve'
export const SERVE_COORDINATION_PROTOCOL = 1
/** orcad restarts its own browser helper; under the serve prefix so older installers park it too. */
export const ORCAD_BROWSER_PARK_LABEL = `${SERVE_LAUNCHD_LABEL_PREFIX}.orcad-browser`
/** A registration this stale belongs to a supervisor that is gone or wedged. */
export const SERVE_SUPERVISOR_HEARTBEAT_STALE_MS = 15_000
export const SERVE_SUPERVISOR_HEARTBEAT_MS = 3_000
/** How long the installer waits for every parked supervisor to stop its server. */
export const SERVE_PARK_ACK_WAIT_MS = 60_000
/** A park the installer never committed or released ends on its own after this. */
export const SERVE_PARK_DEADLINE_MS = 2 * 60_000
/** A committed install that never changed the bundle is treated as cancelled after this. */
export const SERVE_COMMIT_DEADLINE_MS = 10 * 60_000

export type ServeSupervisorRegistration = {
  protocol: 1
  pid: number
  childPid: number | null
  heartbeatAt: number
  label: string
}

export type ServeParkRecord = {
  schemaVersion: 1
  attemptId: string
  installerPid: number
  phase: 'park' | 'commit' | 'unpark'
  createdAt: number
  committedAt?: number
  parkDeadlineAt: number
  commitDeadlineAt: number | null
  /** Info.plist identity when the park began: a change proves the install happened. */
  bundleBefore: string
  supervisorPids: number[]
  /** Automatic idle restarts hold new launches without stopping already-running children. */
  blockNewOnly?: true
  /** Present only on packaged macOS interactive update restarts, never on install-on-quit. */
  desktopRestart?: true
  sourceVersion?: string
  targetVersion?: string
  /** Explicit --user-data-dir of the restarting app; the macOS installer reopens without arguments. */
  userDataDir?: string
}

/** The .app bundle an executable runs from (Contents/MacOS/<name>); only these take part in install parks. */
export function macAppBundleOf(executable: string): string | null {
  const bundle = dirname(dirname(dirname(executable)))
  return bundle.endsWith('.app') ? bundle : null
}

/** Electron's default macOS userData base, shared by every profile of one user. */
export function macCoordinationRoot(homeDir: string): string {
  return join(homeDir, 'Library', 'Application Support', 'orca')
}

export function bundleCoordinationDir(realBundlePath: string, macUserDataRoot: string): string {
  const key = createHash('sha256').update(realBundlePath).digest('hex').slice(0, 32)
  return join(macUserDataRoot, 'bundle-coordination', key)
}

export const supervisorsDir = (dir: string): string => join(dir, 'supervisors')
export const parkRecordPath = (dir: string): string => join(dir, 'park.json')
export const acksDir = (dir: string): string => join(dir, 'acks')
export const ackFileName = (attemptId: string, pid: number): string => `${attemptId}.${pid}.json`

export function isServeSupervisorLabel(label: string | undefined): label is string {
  return (
    typeof label === 'string' &&
    (label === SERVE_LAUNCHD_LABEL_PREFIX || label.startsWith(`${SERVE_LAUNCHD_LABEL_PREFIX}.`))
  )
}

export function parseServeSupervisorRegistration(
  value: unknown
): ServeSupervisorRegistration | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  if (
    !('protocol' in value) ||
    value.protocol !== SERVE_COORDINATION_PROTOCOL ||
    !('pid' in value) ||
    !isPositiveSafeInteger(value.pid) ||
    !('childPid' in value) ||
    (value.childPid !== null && !isPositiveSafeInteger(value.childPid)) ||
    !('heartbeatAt' in value) ||
    typeof value.heartbeatAt !== 'number' ||
    !('label' in value) ||
    !isServeSupervisorLabel(typeof value.label === 'string' ? value.label : undefined)
  ) {
    return null
  }
  return {
    protocol: 1,
    pid: value.pid,
    childPid: value.childPid,
    heartbeatAt: value.heartbeatAt,
    label: String(value.label)
  }
}

function finiteNumberProperty(value: object, key: string): number | undefined {
  const candidate: unknown = Reflect.get(value, key)
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : undefined
}

function nonEmptyStringProperty(value: object, key: string): string | undefined {
  const candidate: unknown = Reflect.get(value, key)
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : undefined
}

function parseDesktopRestartMetadata(
  value: object
): Pick<
  ServeParkRecord,
  'committedAt' | 'desktopRestart' | 'sourceVersion' | 'targetVersion' | 'userDataDir'
> {
  const committedAt = finiteNumberProperty(value, 'committedAt')
  const desktopRestart =
    'desktopRestart' in value && value.desktopRestart === true ? true : undefined
  const sourceVersion = nonEmptyStringProperty(value, 'sourceVersion')
  const targetVersion = nonEmptyStringProperty(value, 'targetVersion')
  const userDataDir = nonEmptyStringProperty(value, 'userDataDir')
  return {
    ...(committedAt !== undefined ? { committedAt } : {}),
    ...(desktopRestart ? { desktopRestart } : {}),
    ...(sourceVersion !== undefined ? { sourceVersion } : {}),
    ...(targetVersion !== undefined ? { targetVersion } : {}),
    ...(userDataDir !== undefined ? { userDataDir } : {})
  }
}

export function parseServeParkRecord(value: unknown): ServeParkRecord | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const createdAt = finiteNumberProperty(value, 'createdAt')
  const parkDeadlineAt = finiteNumberProperty(value, 'parkDeadlineAt')
  const commitDeadlineAt =
    'commitDeadlineAt' in value && value.commitDeadlineAt === null
      ? null
      : finiteNumberProperty(value, 'commitDeadlineAt')
  if (
    !('schemaVersion' in value) ||
    value.schemaVersion !== 1 ||
    !('attemptId' in value) ||
    typeof value.attemptId !== 'string' ||
    value.attemptId.length === 0 ||
    !('installerPid' in value) ||
    !isPositiveSafeInteger(value.installerPid) ||
    !('phase' in value) ||
    (value.phase !== 'park' && value.phase !== 'commit' && value.phase !== 'unpark') ||
    createdAt === undefined ||
    parkDeadlineAt === undefined ||
    commitDeadlineAt === undefined ||
    !('bundleBefore' in value) ||
    typeof value.bundleBefore !== 'string' ||
    !('supervisorPids' in value) ||
    !Array.isArray(value.supervisorPids)
  ) {
    return null
  }
  const blockNewOnly: true | undefined =
    'blockNewOnly' in value && value.blockNewOnly === true ? true : undefined
  return {
    schemaVersion: 1,
    attemptId: value.attemptId,
    installerPid: value.installerPid,
    phase: value.phase,
    createdAt,
    parkDeadlineAt,
    commitDeadlineAt,
    bundleBefore: value.bundleBefore,
    supervisorPids: value.supervisorPids.filter(isPositiveSafeInteger),
    ...(blockNewOnly ? { blockNewOnly } : {}),
    ...parseDesktopRestartMetadata(value)
  }
}

export function isLiveRegistration(
  registration: ServeSupervisorRegistration,
  now: number
): boolean {
  return now - registration.heartbeatAt < SERVE_SUPERVISOR_HEARTBEAT_STALE_MS
}

/** Release only on evidence or deadline so crashed installers/supervisors cannot park services forever. */
export function decideServeParkHold(
  record: ServeParkRecord | null,
  facts: { now: number; installerAlive: boolean; bundleNow: string }
): 'hold' | 'release' {
  if (!record || record.phase === 'unpark') {
    return 'release'
  }
  if (record.phase === 'park') {
    return facts.installerAlive && facts.now < record.parkDeadlineAt ? 'hold' : 'release'
  }
  // Committed: the installer quits into ShipIt by design, so its death proves nothing.
  // A missing bundle is mid-swap, not installed: restarting from it now would fail.
  if (facts.bundleNow !== record.bundleBefore && facts.bundleNow !== formatBundleIdentity(null)) {
    return 'release'
  }
  return record.commitDeadlineAt !== null && facts.now < record.commitDeadlineAt
    ? 'hold'
    : 'release'
}

/** Same-user liveness; EPERM still means the process exists. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

export const bundleInfoPlistPath = (bundlePath: string): string =>
  join(bundlePath, 'Contents', 'Info.plist')

/** ShipIt swaps the whole .app, so Info.plist size or mtime changes even for a same-version reinstall. */
export function formatBundleIdentity(stat: { size: number; mtimeMs: number } | null): string {
  return stat ? `${stat.size}:${Math.trunc(stat.mtimeMs)}` : 'missing'
}

/** Match NSIS's current-user `$LOCALAPPDATA\Orca\install.lock` (config/nsis/orca-process-check.nsh). */
export function windowsLocalAppDataRoot(
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const localAppData = env.LOCALAPPDATA?.trim()
  return localAppData || win32.join(homeDir, 'AppData', 'Local')
}

export function windowsInstallLockPath(localAppDataRoot: string): string {
  return join(localAppDataRoot, 'Orca', 'install.lock')
}

/** Pure ASCII PID written by NSIS; reject empty or malformed contents so stale bytes never hold. */
export function parseWindowsInstallLockPid(raw: string): number | null {
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (!/^[1-9]\d*$/.test(firstLine)) {
    return null
  }
  const pid = Number(firstLine)
  return isPositiveSafeInteger(pid) ? pid : null
}

/** Hold while the NSIS installer that wrote the lock is alive and within the commit deadline. */
export function decideWindowsInstallLockHold(
  lock: { pid: number; mtimeMs: number } | null,
  facts: { now: number; installerAlive: boolean }
): 'hold' | 'release' {
  if (!lock || !facts.installerAlive) {
    return 'release'
  }
  return facts.now - lock.mtimeMs < SERVE_COMMIT_DEADLINE_MS ? 'hold' : 'release'
}
