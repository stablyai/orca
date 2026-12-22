import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'

it('reports the destroy failure when the recipe exits before reading stdin', async () => {
  // Use a standalone runner and exceed the pipe buffer so a broken write would crash the caller.
  const runner = `
    const { runRecipeCommand } = require('./ephemeral-vm-recipe-process.ts')
    const repoPath = process.cwd()
    runRecipeCommand({
      command: 'echo missing-provider >&2 && exit 2',
      repoPath,
      context: { repoPath, recipeId: 'local' },
      mode: 'destroy',
      resultSchemaVersion: 1,
      stdin: 'x'.repeat(512 * 1024)
    }).then(({ exitCode, stderr }) => console.log(exitCode, stderr.trim()))
  `
  const result = await runProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: ['--import', 'tsx', '-e', runner],
    cwd: __dirname
  })
  expect(result.code, result.stderr).toBe(0)
  expect(result.stdout.trim()).toBe('2 missing-provider')
})
