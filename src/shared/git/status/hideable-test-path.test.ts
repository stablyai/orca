import { describe, expect, it } from 'vitest'
import { isHideableTestPath } from './hideable-test-path'

describe('isHideableTestPath', () => {
  it.each([
    'src/app.test.ts',
    'src/__tests__/app.ts',
    'tests/e2e/login.ts',
    'pkg/handler_test.go',
    'src/__snapshots__/app.snap',
    'src/__fixtures__/user.json',
    'test-utils/fixtures/user.json',
    'src/mocks/server.ts',
    'src/Button.stories.tsx',
    'cypress/login.cy.ts',
    'src/api.e2e.ts',
    'src/types.test-d.ts',
    'src/user.fixture.tsx',
    'src/user.mock.ts',
    'vitest.setup.ts',
    'web\\src\\app.test.ts'
  ])('hides %s', (path) => {
    expect(isHideableTestPath(path)).toBe(true)
  })

  it.each([
    'src/app.ts',
    'src/Mockup.ts',
    'src/MockClock.ts',
    'src/fixtures.ts',
    'src/stubs/payments.ts',
    'src/fakes/clock.ts',
    'src/stubborn.ts',
    'src/latest.ts',
    'docs/specs/api.md',
    'src/contest.py',
    'src/fixture-loader/index.ts'
  ])('keeps %s', (path) => {
    expect(isHideableTestPath(path)).toBe(false)
  })
})
