import { appendFileSync } from 'node:fs'

/** SCRATCH: one line per Ctrl+C at each step from the client to the pty. */
export function labHop(hop: string, data: string, note: Record<string, unknown> = {}): void {
  const path = process.env.ORCA_LAB_HOPS
  if (path && data.includes('\x03')) {
    appendFileSync(path, `${JSON.stringify({ hop, t: Date.now(), ...note })}\n`)
  }
}
