import { createRequire } from 'node:module'

/** Runs a script that Node takes with `-e`, which an AOT program has not; argv is left as `-e` leaves it. */
export function runInlineScript(source: string, args: readonly string[]): void {
  process.argv = [process.execPath, ...args]
  // react-doctor-disable-next-line react-doctor/no-eval -- Only fixed scripts from Orca's own source, never input.
  new Function('require', source)(createRequire('/'))
}
