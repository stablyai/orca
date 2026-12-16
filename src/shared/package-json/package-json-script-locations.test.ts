import { expect, it } from 'vitest'
import { findPackageJsonScriptLocations, isPackageJsonPath } from './package-json-script-locations'

it('finds only top-level string scripts with their 1-based key lines', () => {
  const text = [
    '{',
    '  "name": "app",',
    '  "config": { "scripts": { "nested": "no" } },',
    '  "scripts": {',
    '    "dev": "vite",',
    '    "test:e2e": "playwright test --ui",',
    '    "bad": 42,',
    '    "": "empty",',
    '    // a comment',
    '    "lint": "oxlint",',
    '  }',
    '}'
  ].join('\r\n')

  expect(findPackageJsonScriptLocations(text)).toEqual([
    { name: 'dev', command: 'vite', line: 5 },
    { name: 'test:e2e', command: 'playwright test --ui', line: 6 },
    { name: 'lint', command: 'oxlint', line: 10 }
  ])
})

it('returns nothing for unusable documents and matches package.json paths only', () => {
  expect(findPackageJsonScriptLocations('')).toEqual([])
  expect(findPackageJsonScriptLocations('["scripts"]')).toEqual([])
  expect(findPackageJsonScriptLocations('{"scripts": ["dev"]}')).toEqual([])
  expect(isPackageJsonPath('/repo/packages/web/package.json')).toBe(true)
  expect(isPackageJsonPath('C:\\repo\\package.json')).toBe(true)
  expect(isPackageJsonPath('package.json')).toBe(true)
  expect(isPackageJsonPath('/repo/my-package.json')).toBe(false)
  expect(isPackageJsonPath('/repo/package.json.bak')).toBe(false)
})
