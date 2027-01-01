import { expect, it } from 'vitest'
import { buildRunScriptCommand } from './package-json-script-command'

it('keeps plain names bare, double-quotes safe ones and refuses shell-specific ones', () => {
  expect(buildRunScriptCommand('pnpm', 'test:e2e:ui')).toBe('pnpm run test:e2e:ui')
  expect(buildRunScriptCommand('npm', 'build/web')).toBe('npm run build/web')
  expect(buildRunScriptCommand('yarn', 'dev server')).toBe('yarn run "dev server"')
  expect(buildRunScriptCommand('bun', "it's & ok")).toBe('bun run "it\'s & ok"')
  expect(buildRunScriptCommand('npm', '@scope')).toBe('npm run "@scope"')

  for (const unsafe of [
    '',
    '-v',
    'a"b',
    '$HOME',
    'a`b`',
    '%PATH%',
    'a!b',
    'a\\b',
    'a\nb',
    'a\u0003b',
    'say\u201Dhi',
    '\u201Cx',
    '\u201Ex'
  ]) {
    expect(buildRunScriptCommand('npm', unsafe)).toBeNull()
  }
})
