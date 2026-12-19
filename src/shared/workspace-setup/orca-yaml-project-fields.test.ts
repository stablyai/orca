import { describe, expect, it } from 'vitest'
import { parseOrcaYaml } from './orca-yaml'

describe('archive hook timeout', () => {
  it('accepts bounded whole seconds without discarding hooks for invalid values', () => {
    for (const value of [1, 600, 900]) {
      expect(
        parseOrcaYaml(`scripts:\n  archive: echo cleanup\narchiveTimeoutSeconds: ${value}`)
      ).toMatchObject({ scripts: { archive: 'echo cleanup' }, archiveTimeoutSeconds: value })
    }
    for (const value of ['0', '901', '1.5', 'invalid']) {
      const hooks = parseOrcaYaml(
        `scripts:\n  archive: echo cleanup\narchiveTimeoutSeconds: ${value}`
      )
      expect(hooks?.scripts.archive).toBe('echo cleanup')
      expect(hooks?.archiveTimeoutSeconds).toBeUndefined()
    }
  })
})

describe('parseOrcaYaml project fields', () => {
  it('parses initialize, refresh, commands, worktree.include, and names-only secrets', () => {
    const parsed = parseOrcaYaml(`
scripts:
  initialize: pnpm install --frozen-lockfile
  refresh: pnpm install --offline
commands:
  - name: test
    command: pnpm test
    description: Run unit tests
  - name: dev
    command: pnpm dev
    port: 3000
    icon: play
  - name: test
    command: duplicate-ignored
worktree:
  include:
    - .env.local
    - ./config/dev.json
    - ../escape.env
    - /etc/passwd
    - .git/config
secrets:
  - DATABASE_URL
  - name: NPM_TOKEN
    description: Private registry auth
    required: true
    stage: build
    value: should-never-be-parsed
    ref: op://vault/item/field
  - invalid-lowercase-name
`)

    expect(parsed).not.toBeNull()
    expect(parsed?.scripts).toEqual({
      initialize: 'pnpm install --frozen-lockfile',
      refresh: 'pnpm install --offline'
    })
    expect(parsed?.commands).toEqual([
      { name: 'test', command: 'pnpm test', description: 'Run unit tests' },
      { name: 'dev', command: 'pnpm dev', port: 3000, icon: 'play' }
    ])
    expect(parsed?.worktree).toEqual({
      include: ['.env.local', 'config/dev.json']
    })
    expect(parsed?.secrets).toEqual([
      { name: 'DATABASE_URL' },
      {
        name: 'NPM_TOKEN',
        description: 'Private registry auth',
        required: true,
        stage: 'build'
      }
    ])
  })
})
