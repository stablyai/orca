import { createRequire } from 'node:module'

/** Runs a script that Node takes with `-e`, which an AOT program has not; argv is left as `-e` leaves it. */
export function runInlineScript(source: string, args: readonly string[]): void {
  process.argv = [process.execPath, ...args]
  new Function('require', source)(createRequire('/'))
}
