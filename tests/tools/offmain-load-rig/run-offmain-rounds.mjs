#!/usr/bin/env node
// Runs every profile once per round, rotating the order each round so machine drift spreads over all of them.
// Usage: node tests/tools/offmain-load-rig/run-offmain-rounds.mjs [--rounds 3] [--profiles small,p300,p1900] [-- <driver args>]
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const argv = process.argv.slice(2)
const split = argv.indexOf('--')
const own = split === -1 ? argv : argv.slice(0, split)
const passThrough = split === -1 ? [] : argv.slice(split + 1)
const valueOf = (name, fallback) => (own.includes(name) ? own[own.indexOf(name) + 1] : fallback)
const rounds = Number(valueOf('--rounds', '3'))
const profiles = valueOf('--profiles', 'small,p300,p1900').split(',')
const driver = path.join(import.meta.dirname, 'run-offmain-load-rig.mjs')

let failures = 0
for (let round = 0; round < rounds; round += 1) {
  const order = profiles.map((_, i) => profiles[(i + round) % profiles.length])
  for (const profile of order) {
    console.log(`[rounds] round ${round} ${profile} ${new Date().toISOString()}`)
    const result = spawnSync(
      process.execPath,
      [driver, '--profile', profile, '--round', String(round), ...passThrough],
      {
        stdio: 'inherit',
        timeout: 60 * 60 * 1000
      }
    )
    if (result.status !== 0) {
      failures += 1
      console.log(
        `[rounds] round ${round} ${profile} failed (status ${result.status}, signal ${result.signal})`
      )
    }
  }
}
console.log(`[rounds] all done, ${failures} failed`)
process.exitCode = failures > 0 ? 1 : 0
