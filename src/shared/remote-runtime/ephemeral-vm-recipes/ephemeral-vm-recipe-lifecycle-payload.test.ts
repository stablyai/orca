import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { buildEphemeralVmRecipeCleanupCommand } from './ephemeral-vm-recipe-lifecycle-payload'

// Windows generates a cmd.exe command that /bin/sh cannot interpret.
const usesPosixShell = process.platform !== 'win32'

it.runIf(usesPosixShell)(
  'passes the cleanup payload to the destroy step after a directory change',
  () => {
    const command = buildEphemeralVmRecipeCleanupCommand({
      destroyCommand: 'cd . && cat',
      payload: { schemaVersion: 1, mode: 'destroy', recipeId: 'cloud', instanceId: 'vm-123' }
    })

    const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', stdio: 'pipe' })
    expect(output).toBe(
      '{"schemaVersion":1,"mode":"destroy","recipeId":"cloud","instanceId":"vm-123"}\n'
    )
  }
)
