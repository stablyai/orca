/** The port the desktop app is asked to listen on, and the one it got. */
export type ListenPortStatus = {
  /** Listening port setting in effect since launch; null when unset. */
  pinnedPort: number | null
  /** The port tried first when unset. */
  defaultPort: number
  boundPort: number | null
  pinnedPortUnavailable: boolean
}

/** A port from 1 to 65535, or null (unset) for anything else. */
export function normalizeListenPort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535
    ? value
    : null
}

/** Typed text: blank unsets the port, undefined is invalid. */
export function parseListenPortInput(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') {
    return null
  }
  return /^\d+$/.test(trimmed) ? (normalizeListenPort(Number(trimmed)) ?? undefined) : undefined
}
