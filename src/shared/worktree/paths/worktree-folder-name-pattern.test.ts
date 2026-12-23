import { describe, expect, it } from 'vitest'
import {
  fillWorktreeFolderNamePattern,
  parseWorktreeFolderNamePattern
} from './worktree-folder-name-pattern'

describe('parseWorktreeFolderNamePattern', () => {
  it.each(['{name}{salt}', '{repo}-{name}', '{repo}.{name}{salt}', 'wt_{name}', 'ワーク-{name}'])(
    'accepts %s',
    (pattern) => {
      expect(parseWorktreeFolderNamePattern(pattern).ok).toBe(true)
    }
  )

  it.each([
    ['', 'empty'],
    [`{name}${'x'.repeat(64)}`, 'too-long'],
    ['{name', 'unclosed-placeholder'],
    ['{re{name}', 'unclosed-placeholder'],
    ['name}', 'stray-brace'],
    ['{branch}-{name}', 'unknown-placeholder'],
    ['{}{name}', 'unknown-placeholder'],
    ['{NAME}', 'unknown-placeholder'],
    ['{name}-{name}', 'duplicate-placeholder'],
    ['{repo}', 'missing-name'],
    ['wt', 'missing-name'],
    [' {name}', 'invalid-character'],
    ['{name} ', 'invalid-character'],
    ['{repo}/{name}', 'invalid-character'],
    ['{repo}\\{name}', 'invalid-character'],
    ['{repo}:{name}', 'invalid-character'],
    ['{name}*', 'invalid-character'],
    ['{name}?', 'invalid-character'],
    ['"{name}"', 'invalid-character'],
    ['<{name}>', 'invalid-character'],
    ['{name}|x', 'invalid-character'],
    ['{name}\u0000', 'invalid-character'],
    ['{name}\t', 'invalid-character'],
    ['..{name}', 'dot-dot'],
    ['{repo}..{name}', 'dot-dot']
  ])('rejects %j as %s', (pattern, kind) => {
    const parsed = parseWorktreeFolderNamePattern(pattern)
    expect(parsed.ok ? null : parsed.issue.kind).toBe(kind)
  })
})

describe('fillWorktreeFolderNamePattern', () => {
  it.each([
    ['{repo}-{name}', 'my-repo-feature-2'],
    ['-{name}.', 'feature.-2'],
    ['{repo}--{name}{salt}', 'my-repo-feature-2'],
    ['{salt}{name}', '2feature']
  ])('fills %s as %s', (pattern, expected) => {
    const parsed = parseWorktreeFolderNamePattern(pattern)
    if (!parsed.ok) {
      throw new Error(parsed.issue.kind)
    }
    const values = { repo: 'my-repo', name: 'feature', salt: '-2' }
    expect(fillWorktreeFolderNamePattern(parsed.parts, values)).toBe(expected)
  })
})
