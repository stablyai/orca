import { expect, it } from 'vitest'
import { summarizeCommitFailure } from './source-control-commit-failure'
import { summarizePushFailure } from './source-control-push-failure'

const HUSKY_FAILED = 'husky - pre-commit script failed (code 1)'

it('blames lint for a failed commit only when the linter says it failed', () => {
  const outputs = {
    lintPassed: `> eslint .\n\n> node --test\n✖ failing tests:\n${HUSKY_FAILED}`,
    lintWarned: `> eslint .\n✖ 3 problems (0 errors, 3 warnings)\n✖ failing tests:\n${HUSKY_FAILED}`,
    lintKilled: '✖ tsc --noEmit\n✖ eslint --fix\n✖ Task killed: eslint --fix',
    eslintErrors: `> eslint .\n\u001b[31m✖ 12 problems (10 errors, 2 warnings)\u001b[39m\n${HUSKY_FAILED}`,
    oxlintErrors: `> oxlint\nFound 0 warnings and 1 error.\n${HUSKY_FAILED}`,
    eslintLongOutput: `> eslint .\n${"  1:1  error  'foo' is not defined  no-undef\n".repeat(2000)}✖ 2000 problems (2000 errors, 0 warnings)\n${HUSKY_FAILED}`,
    eslintInMonorepo: 'app:lint: ✖ 1 problem (1 error, 0 warnings)',
    eslintInPnpmRecursive: 'packages/app lint: ✖ 1 problem (1 error, 0 warnings)',
    eslintMaxWarnings: `✖ 1 problem (0 errors, 1 warning)\n\nESLint found too many warnings (maximum: 0).\n${HUSKY_FAILED}`,
    oxlintMaxWarnings: `Found 1 warning and 0 errors.\nExceeded maximum number of warnings. Found 1.\n${HUSKY_FAILED}`
  }
  expect(
    Object.entries(outputs).map(([name, output]) => [name, summarizeCommitFailure(output)])
  ).toEqual([
    ['lintPassed', 'Pre-commit hook failed.'],
    ['lintWarned', 'Pre-commit hook failed.'],
    ['lintKilled', 'Pre-commit hook failed.'],
    ['eslintErrors', 'Lint failed during commit.'],
    ['oxlintErrors', 'Lint failed during commit.'],
    ['eslintLongOutput', 'Lint failed during commit.'],
    ['eslintInMonorepo', 'Lint failed during commit.'],
    ['eslintInPnpmRecursive', 'Lint failed during commit.'],
    ['eslintMaxWarnings', 'Lint failed during commit.'],
    ['oxlintMaxWarnings', 'Lint failed during commit.']
  ])
})

it('names the hook when a push is stopped by a step after lint', () => {
  const output = "$ eslint .\n$ node --test\nerror: failed to push some refs to 'origin'"
  expect(summarizePushFailure(output)).toBe('Pre-push hook failed.')
})
