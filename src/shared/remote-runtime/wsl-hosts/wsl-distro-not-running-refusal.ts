// A background read refused so it would not boot a stopped WSL distro. The text is the contract:
// it reaches the renderer through IPC and remote clients as a plain `runtime_error` message.

import { wslSetVersion2Command } from './wsl-set-version-command'

/** `retryStartsIt`: false where the surface's Retry is itself background and can't start it. */
export function wslDistroStoppedMessage(distro: string, retryStartsIt = true): string {
  return retryStartsIt
    ? `WSL distro '${distro}' is not running. Retry, or open a terminal in it, to start it.`
    : `WSL distro '${distro}' is not running. Open a terminal in it to start it.`
}

export function wslDistroUnverifiableMessage(distro: string): string {
  return `WSL didn't answer whether '${distro}' is running, so Orca left it alone. Retry in a moment.`
}

/** The stable code an offline-bridge refusal carries in its text (only text crosses IPC and RPC). */
export const WSL_BRIDGE_OFFLINE_CODE = 'WSL_BRIDGE_OFFLINE'

// Marks a Windows drive seen through the distro, whose way back is its drive path, not a move.
const DRIVE_MARK = '(windows-drive)'
// Marks a Windows-drive project's workspace inside the distro, which no move takes.
const DRIVE_PROJECT_MARK = '(drive-project-workspace)'

/**
 * A local bridge project once the bridge is offline. Not a not-running refusal: no act
 * lifts it, so nothing offers to start the distro or waits for it to run.
 */
export function wslBridgeOfflineMessage(
  distro: string,
  drive = false,
  driveProject = false
): string {
  if (driveProject && !drive) {
    return `${WSL_BRIDGE_OFFLINE_CODE} '${distro}' ${DRIVE_PROJECT_MARK}: this workspace is inside WSL, which Orca no longer opens from Windows. Remove it from Orca (its files stay in WSL), or open it from a WSL terminal.`
  }
  return drive
    ? `${WSL_BRIDGE_OFFLINE_CODE} '${distro}' ${DRIVE_MARK}: Windows-drive projects opened through this WSL distro are offline. Open them at their Windows drive path, or remove them from Orca.`
    : `${WSL_BRIDGE_OFFLINE_CODE} '${distro}': projects in this WSL distro opened from Windows are offline. Move them to the ${distro} host, or remove them from Orca. If ${distro} uses WSL 1, convert it first: ${wslSetVersion2Command(distro)}`
}

const escapeMark = (mark: string): string => mark.replace(/[()]/g, '\\$&')
const BRIDGE_OFFLINE_REFUSAL = new RegExp(
  `${WSL_BRIDGE_OFFLINE_CODE} '([^']+)'(?: (${escapeMark(DRIVE_MARK)}|${escapeMark(DRIVE_PROJECT_MARK)}))?`
)

const BRIDGE_OFFLINE_LEAD = new RegExp(`${BRIDGE_OFFLINE_REFUSAL.source}: (.)`)

/** The refusal without its code, for a reader that shows the host's English. */
export function wslBridgeOfflineSentence(message: string): string {
  return message.replace(BRIDGE_OFFLINE_LEAD, (...groups) => String(groups[3]).toUpperCase())
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : ''
}

/** Rethrows an offline-bridge refusal, which names its own way out; a generic catch would hide it. */
export function rethrowWslBridgeOfflineRefusal(error: unknown): void {
  if (wslBridgeOfflineRefusalDistro(error) !== null) {
    throw error
  }
}

/** The distro an offline-bridge refusal names (as spelled), matched by its code; null otherwise. */
export function wslBridgeOfflineRefusalDistro(error: unknown): string | null {
  return wslBridgeOfflineRefusal(error)?.distro ?? null
}

/**
 * The offline-bridge refusal's distro, whether it names a Windows drive seen through it, and
 * whether it names a Windows-drive project's workspace inside the distro.
 */
export function wslBridgeOfflineRefusal(
  error: unknown
): { distro: string; drive: boolean; driveProject: boolean } | null {
  const match = BRIDGE_OFFLINE_REFUSAL.exec(messageOf(error))
  return match
    ? {
        distro: match[1],
        drive: match[2] === DRIVE_MARK,
        driveProject: match[2] === DRIVE_PROJECT_MARK
      }
    : null
}

// Any wording after the sentence counts, so callers that phrase the remedy differently still match.
const NOT_RUNNING_REFUSAL =
  /WSL distro '([^']+)' is not running\.|WSL didn't answer whether '([^']+)' is running/

/**
 * The gate's stopped or unverifiable refusal, matched by text: over IPC and RPC only the message
 * survives. A poller keeps its last data on it instead of reporting a failure.
 */
export function isWslDistroNotRunningRefusal(error: unknown): boolean {
  // An offline bridge project refuses the same way: keep the last data, report no failure.
  return NOT_RUNNING_REFUSAL.test(messageOf(error)) || wslBridgeOfflineRefusalDistro(error) !== null
}

/** The distro a stopped or unverifiable refusal names, lower-cased; null for any other error. */
export function wslNotRunningRefusalDistro(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const match = NOT_RUNNING_REFUSAL.exec(message)
  return (match?.[1] ?? match?.[2])?.toLowerCase() ?? null
}

/** The distro (as spelled) of a stopped refusal: WSL said it is not running, rather than not answering. */
export function wslStoppedRefusalDistro(error: unknown): string | undefined {
  return NOT_RUNNING_REFUSAL.exec(messageOf(error))?.[1]
}

export function isWslDistroStoppedRefusal(error: unknown): boolean {
  return wslStoppedRefusalDistro(error) !== undefined
}

/** A stopped refusal reworded for a surface whose Retry can't start the distro; null for any other error. */
export function wslStoppedRefusalWithoutRetry(error: unknown): string | null {
  const distro = wslStoppedRefusalDistro(error)
  return distro === undefined ? null : wslDistroStoppedMessage(distro, false)
}
