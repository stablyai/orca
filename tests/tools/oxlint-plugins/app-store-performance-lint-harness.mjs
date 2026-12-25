import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const OXLINT_BIN = path.join(ROOT, 'node_modules/oxlint/bin/oxlint')
const PLUGIN_SPECIFIER = path.join(ROOT, 'config/oxlint-plugins/app-store-performance.mjs')

export function createAppStoreLintHarness({ wildcard = false } = {}) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'orca-app-store-lint-'))
  const configPath = path.join(tempRoot, 'oxlint.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      plugins: [],
      categories: {
        correctness: 'off',
        suspicious: 'off',
        pedantic: 'off',
        perf: 'off',
        style: 'off',
        restriction: 'off',
        nursery: 'off'
      },
      jsPlugins: [{ name: 'app-store-performance', specifier: PLUGIN_SPECIFIER }],
      rules: {
        'app-store-performance/no-hidden-selector-read': 'error',
        'app-store-performance/no-wildcard-subscription': wildcard ? 'error' : 'off',
        'app-store-performance/no-fresh-selector-result': 'error',
        'app-store-performance/no-nested-fresh-under-shallow': 'error',
        'app-store-performance/no-whole-hot-map-selector': 'error',
        'app-store-performance/no-action-selector': 'error',
        'app-store-performance/no-full-state-spread-in-set': 'error',
        'app-store-performance/prefer-key-scoped-selector': 'error'
      }
    })
  )

  return {
    lintSnippet(relPath, code) {
      const fullPath = path.join(tempRoot, relPath)
      mkdirSync(path.dirname(fullPath), { recursive: true })
      writeFileSync(fullPath, code)
      let stdout = ''
      try {
        stdout = execFileSync(
          process.execPath,
          [OXLINT_BIN, '--config', configPath, '--format', 'json', fullPath],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        )
      } catch (err) {
        stdout = String(err.stdout ?? '')
      }
      const parsed = JSON.parse(stdout)
      return (parsed.diagnostics ?? []).map((d) => ({
        code: d.code,
        message: d.message
      }))
    },
    cleanup() {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}
