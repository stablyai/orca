import { describe, expect, it } from 'vitest'
import { parseOrcaYaml } from './orca-yaml'

describe('orca.yaml cleanup section', () => {
  it('parses cleanup rules shorthands and regenerable patterns even without scripts', () => {
    const parsed = parseOrcaYaml(`
cleanup:
  rules:
    merged: true
    unchanged: 7
    inactive:
      enabled: true
      afterDays: 30
      action: delete
    keepWhen: uncommitted
  regenerable:
    - .turbo
    - ./packages/*/dist/
    - coverage\\**
`)

    expect(parsed).toEqual({
      scripts: {},
      cleanup: {
        rules: {
          merged: { enabled: true },
          unchanged: { enabled: true, afterDays: 7 },
          inactive: { enabled: true, afterDays: 30, action: 'delete' },
          keepWhen: 'uncommitted'
        },
        regenerable: ['.turbo', 'packages/*/dist', 'coverage/**']
      }
    })
  })

  it('drops unsafe traversal, empty entries, and out-of-range day thresholds', () => {
    const parsed = parseOrcaYaml(`
cleanup:
  rules:
    unchanged: 0
    inactive: 99999
    keepWhen: invalid-value
  regenerable:
    - ""
    - "../secret"
    - "vendor/cache"
    - "./.cache"
    - ".cache"
`)

    expect(parsed).toEqual({
      scripts: {},
      cleanup: {
        regenerable: ['vendor/cache', '.cache']
      }
    })
  })
})
