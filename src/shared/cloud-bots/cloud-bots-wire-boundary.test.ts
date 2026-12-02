import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The wire is read by the connector mirror and by Sandbox Control through the desktop pin, so it may
// import zod and its own siblings only: nothing from the app, Node or other shared modules.
const dir = __dirname
const sources = readdirSync(dir).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.test.ts')
)
const IMPORT =
  /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g

describe('cloud-bots wire import boundary', () => {
  it('has the contract files', () => {
    expect(sources).toEqual(
      expect.arrayContaining([
        'cloud-bots-wire.ts',
        'cloud-bots-policy-wire.ts',
        'cloud-bots-agent-login-wire.ts',
        'cloud-bots-inspect-wire.ts',
        'cloud-bots-board-wire.ts',
        'cloud-bots-merge-wire.ts',
        'cloud-bots-memory-wire.ts',
        'cloud-bots-export-wire.ts',
        'cloud-bots-artifact-wire.ts',
        'cloud-bots-handback-wire.ts',
        'cloud-bots-slack-wire.ts',
        'cloud-bots-conversation-wire.ts',
        'cloud-bots-run-wire.ts',
        'cloud-bots-wait-reason-wire.ts',
        'cloud-bots-schedule-wire.ts',
        'cloud-bots-errors.ts',
        'bot-delegation-wire.ts',
        'cloud-bots-wire-fixtures.ts'
      ])
    )
  })

  for (const file of sources) {
    it(`${file} imports only zod and siblings`, () => {
      const text = readFileSync(join(dir, file), 'utf8')
      const specifiers = [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3])
      const bad = specifiers.filter((s) => s !== 'zod' && !/^\.\/[a-z0-9-]+$/.test(s))
      expect(bad).toEqual([])
    })
  }
})
