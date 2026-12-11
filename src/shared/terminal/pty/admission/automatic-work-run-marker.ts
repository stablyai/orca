// Use the prior terminal-host marker to admit automatic restores; the host owns persistence and clocks.
import type { AutomaticWorkMode } from './spawn-admission-contract'

export type BootIdentity = {
  /** Wall-clock boot time, compared with a tolerance; null where it cannot identify a boot. */
  bootTimeMs: number | null
  /** Exact per-boot id where the OS exposes one (Linux). */
  bootId: string | null
}

export type AutomaticWorkRunMarker = {
  schemaVersion: 1
  boot: BootIdentity
  /** `running`: automatic work was admitted and the host has not exited cleanly since. */
  state: 'running' | 'clean-exit'
  mode: AutomaticWorkMode
}

const BOOT_TIME_TOLERANCE_MS = 120_000

export function isSameBoot(a: BootIdentity, b: BootIdentity): boolean {
  if (a.bootId !== null && b.bootId !== null) {
    return a.bootId === b.bootId
  }
  if (a.bootTimeMs === null || b.bootTimeMs === null) {
    return false
  }
  return Math.abs(a.bootTimeMs - b.bootTimeMs) <= BOOT_TIME_TOLERANCE_MS
}

/** An unclean host exit during the same boot pauses automatic restores until explicit resume; a new boot uses normal budget. Existing pauses survive reboot. */
export function decideStartupAutomaticWorkMode(
  previous: AutomaticWorkRunMarker | null,
  current: BootIdentity,
  now: number
): AutomaticWorkMode {
  if (!previous) {
    return { kind: 'normal' }
  }
  if (previous.mode.kind === 'paused') {
    return previous.mode
  }
  if (previous.state === 'running' && isSameBoot(previous.boot, current)) {
    return { kind: 'paused', reason: 'unclean_host_death', since: now }
  }
  return { kind: 'normal' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPausedReason(value: unknown): value is 'unclean_host_death' | 'pressure' | 'operator' {
  return value === 'unclean_host_death' || value === 'pressure' || value === 'operator'
}

/** Unreadable or foreign content reads as "no previous run", never as a pause. */
export function parseAutomaticWorkRunMarker(text: string): AutomaticWorkRunMarker | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) {
    return null
  }
  const { boot, state, mode } = parsed
  if (!isRecord(boot)) {
    return null
  }
  const { bootTimeMs, bootId } = boot
  if (
    (bootTimeMs !== null && (typeof bootTimeMs !== 'number' || !Number.isFinite(bootTimeMs))) ||
    (bootId !== null && typeof bootId !== 'string')
  ) {
    return null
  }
  if (state !== 'running' && state !== 'clean-exit') {
    return null
  }
  if (!isRecord(mode)) {
    return null
  }
  let parsedMode: AutomaticWorkMode
  if (mode.kind === 'normal') {
    parsedMode = { kind: 'normal' }
  } else if (
    mode.kind === 'paused' &&
    isPausedReason(mode.reason) &&
    typeof mode.since === 'number' &&
    Number.isFinite(mode.since)
  ) {
    parsedMode = { kind: 'paused', reason: mode.reason, since: mode.since }
  } else {
    return null
  }
  return {
    schemaVersion: 1,
    boot: { bootTimeMs, bootId },
    state,
    mode: parsedMode
  }
}
