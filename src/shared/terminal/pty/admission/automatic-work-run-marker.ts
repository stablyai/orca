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

function parseMode(value: unknown): AutomaticWorkMode | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.kind === 'normal') {
    return { kind: 'normal' }
  }
  if (
    value.kind === 'paused' &&
    (value.reason === 'unclean_host_death' ||
      value.reason === 'pressure' ||
      value.reason === 'operator') &&
    typeof value.since === 'number' &&
    Number.isFinite(value.since)
  ) {
    return { kind: 'paused', reason: value.reason, since: value.since }
  }
  return null
}

/** Unreadable or foreign content reads as "no previous run", never as a pause. */
export function parseAutomaticWorkRunMarker(text: string): AutomaticWorkRunMarker | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || !isRecord(parsed.boot)) {
    return null
  }
  const { bootTimeMs, bootId } = parsed.boot
  if (
    (bootTimeMs !== null && (typeof bootTimeMs !== 'number' || !Number.isFinite(bootTimeMs))) ||
    (bootId !== null && typeof bootId !== 'string')
  ) {
    return null
  }
  if (parsed.state !== 'running' && parsed.state !== 'clean-exit') {
    return null
  }
  const mode = parseMode(parsed.mode)
  if (!mode) {
    return null
  }
  return {
    schemaVersion: 1,
    boot: { bootTimeMs, bootId },
    state: parsed.state,
    mode
  }
}
