import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundledRipgrepCommand } from '../../main/ripgrep/bundled-ripgrep-path'
import {
  buildExcludePathPrefixes,
  buildRgArgsForQuickOpen,
  normalizeExcludePathPrefixes,
  normalizeQuickOpenRgLine,
  shouldExcludeQuickOpenRelPath
} from './quick-open-filter'

describe('buildExcludePathPrefixes', () => {
  it('keeps dot-dot-prefixed names inside the root while rejecting parent escapes', () => {
    expect(
      buildExcludePathPrefixes('/home/u/repo', [
        '/home/u/repo/..env',
        '/home/u/repo/..workspace/app',
        '/home/u/repo/../outside'
      ])
    ).toEqual(['..env', '..workspace/app'])
  })
})

describe('normalizeExcludePathPrefixes', () => {
  it('normalizes separators, deduplicates, drops blank, parent-segment, drive-absolute and UNC entries, and gives the same answer twice', () => {
    const once = normalizeExcludePathPrefixes([
      './vendor/',
      'vendor\\sub',
      '/docs//archive',
      'docs/./archive',
      '../outside',
      'C:\\abs\\x',
      '\\\\server\\share',
      '  ',
      'vendor',
      42,
      '/C:/x',
      './ lead',
      'a\0b',
      'two\nlines'
    ])
    expect(once).toEqual(['vendor', 'vendor/sub', 'docs/archive'])
    expect(normalizeExcludePathPrefixes(once)).toEqual(['vendor', 'vendor/sub', 'docs/archive'])
    expect(normalizeExcludePathPrefixes(['/C:/x', './ lead', 'vendor'])).toEqual(['vendor'])
  })
})

describe('buildRgArgsForQuickOpen', () => {
  it('excludes a nested worktree only at the root, not same-named folders deeper', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-quick-open-exclude-'))
    try {
      for (const file of ['wt/inside.ts', 'src/wt/keep.ts', 'top.ts']) {
        mkdirSync(join(root, file, '..'), { recursive: true })
        writeFileSync(join(root, file), '')
      }
      const args = buildRgArgsForQuickOpen({
        searchRoot: '.',
        excludePathPrefixes: buildExcludePathPrefixes(root, [join(root, 'wt')]),
        forceSlashSeparator: process.platform === 'win32'
      })
      for (const pass of [args.primary, args.ignoredPass]) {
        const result = spawnSync(bundledRipgrepCommand(), pass, { cwd: root, encoding: 'utf8' })
        const listed = result.stdout
          .split('\0')
          .map((line) => normalizeQuickOpenRgLine(line, { kind: 'cwd-relative' }))
          .filter((path) => path !== null)
          .toSorted()
        expect(listed).toEqual(['src/wt/keep.ts', 'top.ts'])
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('shouldExcludeQuickOpenRelPath', () => {
  it('preserves normalized Windows and UNC exclusion boundaries', () => {
    for (const [root, excluded] of [
      ['C:\\Repo', 'C:\\Repo\\trees\\one'],
      ['\\\\server\\share\\repo', '\\\\server\\share\\repo\\trees\\one']
    ]) {
      const prefixes = buildExcludePathPrefixes(root, [excluded])
      expect(prefixes).toEqual(['trees/one'])
      expect(shouldExcludeQuickOpenRelPath('trees/one/file.ts', prefixes)).toBe(true)
      expect(shouldExcludeQuickOpenRelPath('trees/one-more/file.ts', prefixes)).toBe(false)
    }
  })

  it('does not match sibling paths with a shared prefix', () => {
    expect(shouldExcludeQuickOpenRelPath('packages/app2/x.ts', ['packages/app'])).toBe(false)
    expect(shouldExcludeQuickOpenRelPath('packages/application', ['packages/app'])).toBe(false)
  })
})

describe('normalizeQuickOpenRgLine', () => {
  it('keeps cwd-relative dot-dot-prefixed names but rejects parent escapes', () => {
    expect(normalizeQuickOpenRgLine('./..fixtures/a.ts', { kind: 'cwd-relative' })).toBe(
      '..fixtures/a.ts'
    )
    expect(normalizeQuickOpenRgLine('..env', { kind: 'cwd-relative' })).toBe('..env')
    expect(normalizeQuickOpenRgLine('..workspace/file.ts', { kind: 'cwd-relative' })).toBe(
      '..workspace/file.ts'
    )
    expect(normalizeQuickOpenRgLine('../outside.ts', { kind: 'cwd-relative' })).toBeNull()
    expect(normalizeQuickOpenRgLine('..', { kind: 'cwd-relative' })).toBeNull()
  })

  it('preserves a trailing carriage return in a NUL-delimited filename', () => {
    expect(normalizeQuickOpenRgLine('/root/a.ts\r', { kind: 'absolute', rootPath: '/root' })).toBe(
      'a.ts\r'
    )
  })
})
